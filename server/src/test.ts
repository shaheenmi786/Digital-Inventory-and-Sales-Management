import dotenv from 'dotenv';
import path from 'path';

// Load environment variables
dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

import http from 'http';
import jwt from 'jsonwebtoken';
import { prisma } from './prisma/client';
import { seedDatabase } from './prisma/seed';
import createApp from './app';
import { getJwtSecret } from './config/env';

const JWT_SECRET = getJwtSecret();

function assert(condition: any, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Assertion Failed: ${message}`);
  }
}

async function runTests() {
  console.log('🧪 Starting end-to-end verification tests...');

  let server: http.Server | null = null;

  try {
    // 1. Database connection & ensure seeded
    await prisma.$connect();
    console.log('  ✓ Prisma DB connection successful');
    await seedDatabase();

    // 2. Fetch test accounts
    const owner = await prisma.user.findFirst({ where: { role: 'OWNER' } });
    const staff = await prisma.user.findFirst({ where: { role: 'STAFF' } });
    const customer = await prisma.user.findFirst({ where: { role: 'CUSTOMER' } });

    assert(owner, 'Owner user must exist in database');
    assert(staff, 'Staff user must exist in database');
    assert(customer, 'Customer user must exist in database');
    console.log(`  ✓ Verified test users exist (Owner: ${owner!.email}, Staff: ${staff!.email}, Customer: ${customer!.email})`);

    // 3. Start test HTTP server on random available port
    const app = createApp();
    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server!.address() as any;
    const baseUrl = `http://127.0.0.1:${address.port}`;
    console.log(`  ✓ Test server running at ${baseUrl}`);

    // Generate JWT tokens for each role
    const ownerToken = jwt.sign({ id: owner!.id, email: owner!.email }, JWT_SECRET, { expiresIn: '1h' });
    const staffToken = jwt.sign({ id: staff!.id, email: staff!.email }, JWT_SECRET, { expiresIn: '1h' });
    const customerToken = jwt.sign({ id: customer!.id, email: customer!.email }, JWT_SECRET, { expiresIn: '1h' });

    // =========================================================================
    // TEST SUITE 1: Verify resetToken is REMOVED from POST /api/auth/forgot-password
    // =========================================================================
    console.log('\n🔒 [TEST SUITE 1] Verifying forgot-password security...');
    {
      const res = await fetch(`${baseUrl}/api/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: owner!.email }),
      });
      const data = await res.json() as any;

      assert(res.status === 200, `Expected status 200, got ${res.status}`);
      assert(data.success === true, 'Response should have success: true');
      assert(data.resetToken === undefined, `CRITICAL SECURITY CHECK: resetToken MUST be undefined, but got "${data.resetToken}"`);
      assert(
        data.message === 'If that email exists, password reset instructions have been sent.',
        `Unexpected response message: ${data.message}`
      );

      // Verify in DB that resetToken was actually set internally
      const updatedOwner = await prisma.user.findUnique({ where: { id: owner!.id } });
      assert(updatedOwner?.resetToken, 'Internal resetToken should be stored in database');
      assert(updatedOwner?.resetTokenExpiry, 'Internal resetTokenExpiry should be stored in database');

      console.log('  ✓ POST /api/auth/forgot-password does NOT expose resetToken in response JSON');
      console.log('  ✓ Internal resetToken securely stored in database without client leakage');
    }

    // =========================================================================
    // TEST SUITE 1.5: Verify NO auto-linking of customers to firstBusiness
    // =========================================================================
    console.log('\n🚫 [TEST SUITE 1.5] Verifying no auto-linking of customers to firstBusiness...');
    {
      const testEmail = `newcustomer_${Date.now()}@example.com`;
      const res = await fetch(`${baseUrl}/api/auth/register-customer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: 'Independent Customer',
          email: testEmail,
          password: 'Password@12345!', // satisfies strong password requirements
          phone: '+91 99000 11223',
        }),
      });
      assert(res.status === 201, `Expected 201 on register-customer, got ${res.status}`);

      const newUser = await prisma.user.findUnique({ where: { email: testEmail } });
      assert(newUser, 'New customer user should be created in database');
      assert(newUser?.businessId === null, 'New customer should NOT have businessId set');

      const linkedCustomerRecord = await prisma.customer.findFirst({ where: { userId: newUser!.id } });
      assert(linkedCustomerRecord === null, 'New customer must NOT be auto-linked to any store in Customer table');
      console.log('  ✓ Customer registration does NOT auto-link user to firstBusiness');
    }

    // =========================================================================
    // TEST SUITE 1.6: Verify database price lookup enforcement on orders
    // =========================================================================
    console.log('\n💰 [TEST SUITE 1.6] Verifying database price lookup enforcement on POS orders...');
    {
      const targetProduct = await prisma.product.findFirst({
        where: { businessId: owner!.businessId!, isArchived: false, quantity: { gt: 5 } },
      });
      assert(targetProduct, 'Target product for order price test must exist');

      // Attempt to tamper with price: send unitPrice: 0.01 when real sellingPrice is targetProduct.sellingPrice (e.g. > 50)
      const tamperedPrice = 0.01;
      const orderRes = await fetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${staffToken}`,
        },
        body: JSON.stringify({
          items: [{ productId: targetProduct!.id, quantity: 1, unitPrice: tamperedPrice }],
          paymentMethod: 'CASH',
        }),
      });

      const orderData = await orderRes.json() as any;
      assert(orderRes.status === 201, `Expected 201 on order creation, got ${orderRes.status}: ${JSON.stringify(orderData)}`);
      assert(
        orderData.data.items[0].unitPrice === targetProduct!.sellingPrice,
        `SECURITY CHECK FAILED: unitPrice was tampered! Expected ${targetProduct!.sellingPrice}, got ${orderData.data.items[0].unitPrice}`
      );
      assert(
        orderData.data.items[0].unitPrice !== tamperedPrice,
        'SECURITY CHECK FAILED: client-tampered unitPrice was accepted!'
      );
      console.log(`  ✓ Enforced database price (₹${targetProduct!.sellingPrice}) - ignored client-tampered price (₹${tamperedPrice})`);

      // Verify that negative quantities are rejected
      const negativeQtyRes = await fetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${staffToken}`,
        },
        body: JSON.stringify({
          items: [{ productId: targetProduct!.id, quantity: -5 }],
          paymentMethod: 'CASH',
        }),
      });
      assert(negativeQtyRes.status === 400, `Expected 400 on negative quantity, got ${negativeQtyRes.status}`);
      console.log('  ✓ Rejected negative order quantity (400 Bad Request)');
    }

    // =========================================================================
    // TEST SUITE 2: Verify RBAC permissions (CUSTOMER blocked, STAFF & OWNER allowed)
    // =========================================================================
    console.log('\n🛡️ [TEST SUITE 2] Verifying RBAC permission matrix across admin routes...');

    // 2.1 CUSTOMER must be rejected (403 Forbidden) from admin catalog & reporting operations
    {
      const productPostRes = await fetch(`${baseUrl}/api/products`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${customerToken}`,
        },
        body: JSON.stringify({ name: 'Malicious Rice', sellingPrice: 100, quantity: 10 }),
      });
      assert(productPostRes.status === 403, `Customer POST /api/products expected 403, got ${productPostRes.status}`);
      console.log('  ✓ CUSTOMER is blocked (403) from creating products (POST /api/products)');

      const dashboardRes = await fetch(`${baseUrl}/api/reports/dashboard`, {
        headers: { Authorization: `Bearer ${customerToken}` },
      });
      assert(dashboardRes.status === 403, `Customer GET /api/reports/dashboard expected 403, got ${dashboardRes.status}`);
      console.log('  ✓ CUSTOMER is blocked (403) from viewing financial dashboard (GET /api/reports/dashboard)');

      const salesReportRes = await fetch(`${baseUrl}/api/reports/sales`, {
        headers: { Authorization: `Bearer ${customerToken}` },
      });
      assert(salesReportRes.status === 403, `Customer GET /api/reports/sales expected 403, got ${salesReportRes.status}`);
      console.log('  ✓ CUSTOMER is blocked (403) from viewing sales analytics (GET /api/reports/sales)');

      const categoryPostRes = await fetch(`${baseUrl}/api/categories`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${customerToken}`,
        },
        body: JSON.stringify({ name: 'Hacked Category' }),
      });
      assert(categoryPostRes.status === 403, `Customer POST /api/categories expected 403, got ${categoryPostRes.status}`);
      console.log('  ✓ CUSTOMER is blocked (403) from creating categories (POST /api/categories)');

      const offerPostRes = await fetch(`${baseUrl}/api/offers`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${customerToken}`,
        },
        body: JSON.stringify({ title: 'Free 100% Off', discountValue: 100, endDate: new Date().toISOString() }),
      });
      assert(offerPostRes.status === 403, `Customer POST /api/offers expected 403, got ${offerPostRes.status}`);
      console.log('  ✓ CUSTOMER is blocked (403) from creating promotional offers (POST /api/offers)');

      const adjustRes = await fetch(`${baseUrl}/api/inventory/adjust`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${customerToken}`,
        },
        body: JSON.stringify({ productId: 'dummy', delta: 10 }),
      });
      assert(adjustRes.status === 403, `Customer POST /api/inventory/adjust expected 403, got ${adjustRes.status}`);
      console.log('  ✓ CUSTOMER is blocked (403) from inventory adjustments (POST /api/inventory/adjust)');

      const binDeleteRes = await fetch(`${baseUrl}/api/bin/dummy-id`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${customerToken}` },
      });
      assert(binDeleteRes.status === 403, `Customer DELETE /api/bin/:id expected 403, got ${binDeleteRes.status}`);
      console.log('  ✓ CUSTOMER is blocked (403) from permanent bin deletion (DELETE /api/bin/:id)');
    }

    // 2.2 STAFF must be granted access to operational endpoints, but blocked from Owner-only reports/purges
    {
      const staffDashboardRes = await fetch(`${baseUrl}/api/reports/dashboard`, {
        headers: { Authorization: `Bearer ${staffToken}` },
      });
      assert(staffDashboardRes.status === 403, `Staff GET /api/reports/dashboard expected 403, got ${staffDashboardRes.status}`);
      console.log('  ✓ STAFF is blocked (403) from owner-only financial dashboard (GET /api/reports/dashboard)');

      const staffBinDeleteRes = await fetch(`${baseUrl}/api/bin/dummy-id`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${staffToken}` },
      });
      assert(staffBinDeleteRes.status === 403, `Staff DELETE /api/bin/:id expected 403, got ${staffBinDeleteRes.status}`);
      console.log('  ✓ STAFF is blocked (403) from owner-only permanent bin deletion (DELETE /api/bin/:id)');

      const staffNotificationsRes = await fetch(`${baseUrl}/api/notifications`, {
        headers: { Authorization: `Bearer ${staffToken}` },
      });
      assert(staffNotificationsRes.status === 200, `Staff GET /api/notifications expected 200, got ${staffNotificationsRes.status}`);
      console.log('  ✓ STAFF is permitted (200) to access store notifications (GET /api/notifications)');

      const staffOffersRes = await fetch(`${baseUrl}/api/offers`, {
        headers: { Authorization: `Bearer ${staffToken}` },
      });
      assert(staffOffersRes.status === 200, `Staff GET /api/offers expected 200, got ${staffOffersRes.status}`);
      console.log('  ✓ STAFF is permitted (200) to view active offers for POS (GET /api/offers)');

      const staffBinGetRes = await fetch(`${baseUrl}/api/bin`, {
        headers: { Authorization: `Bearer ${staffToken}` },
      });
      assert(staffBinGetRes.status === 200, `Staff GET /api/bin expected 200, got ${staffBinGetRes.status}`);
      console.log('  ✓ STAFF is permitted (200) to view archived items in bin (GET /api/bin)');
    }

    // 2.3 OWNER must be permitted across all management and reporting endpoints
    {
      const ownerDashboardRes = await fetch(`${baseUrl}/api/reports/dashboard`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert(ownerDashboardRes.status === 200, `Owner GET /api/reports/dashboard expected 200, got ${ownerDashboardRes.status}`);
      console.log('  ✓ OWNER is permitted (200) to access store performance dashboard');

      const ownerSalesReportRes = await fetch(`${baseUrl}/api/reports/sales`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert(ownerSalesReportRes.status === 200, `Owner GET /api/reports/sales expected 200, got ${ownerSalesReportRes.status}`);
      console.log('  ✓ OWNER is permitted (200) to access sales reports');

      const ownerOffersRes = await fetch(`${baseUrl}/api/offers`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert(ownerOffersRes.status === 200, `Owner GET /api/offers expected 200, got ${ownerOffersRes.status}`);
      console.log('  ✓ OWNER is permitted (200) to view and manage offers');
    }

    // =========================================================================
    // TEST SUITE 3: Customer Scraping Protection & Order Access Isolation
    // =========================================================================
    console.log('\n🔒 [TEST SUITE 3] Verifying protection of GET /api/customers and GET /api/orders from unauthorized customer scraping...');

    // 3.1 Verify GET /api/customers scraping protection
    {
      // Unauthenticated request must be rejected (401)
      const unauthRes = await fetch(`${baseUrl}/api/customers`);
      assert(unauthRes.status === 401, `Unauthenticated GET /api/customers expected 401, got ${unauthRes.status}`);
      console.log('  ✓ Unauthenticated GET /api/customers is blocked (401 Unauthorized)');

      // CUSTOMER must be blocked (403) from scraping customer list
      const customerScrapeRes = await fetch(`${baseUrl}/api/customers`, {
        headers: { Authorization: `Bearer ${customerToken}` },
      });
      assert(customerScrapeRes.status === 403, `Customer GET /api/customers expected 403 Forbidden, got ${customerScrapeRes.status}`);
      const scrapeData = await customerScrapeRes.json() as any;
      assert(scrapeData.success === false, 'Scrape attempt should have success: false');
      console.log('  ✓ CUSTOMER role is strictly blocked (403 Forbidden) from scraping GET /api/customers directory');

      // STAFF and OWNER must be permitted (200) to view CRM customers
      const staffCustomersRes = await fetch(`${baseUrl}/api/customers`, {
        headers: { Authorization: `Bearer ${staffToken}` },
      });
      assert(staffCustomersRes.status === 200, `Staff GET /api/customers expected 200, got ${staffCustomersRes.status}`);
      const staffCustData = await staffCustomersRes.json() as any;
      assert(Array.isArray(staffCustData.data) && staffCustData.data.length > 0, 'Staff should receive customer list');
      console.log(`  ✓ STAFF is permitted (200) to access customer CRM directory (${staffCustData.data.length} records)`);

      const ownerCustomersRes = await fetch(`${baseUrl}/api/customers`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert(ownerCustomersRes.status === 200, `Owner GET /api/customers expected 200, got ${ownerCustomersRes.status}`);
      console.log('  ✓ OWNER is permitted (200) to access customer CRM directory');
    }

    // 3.2 Verify Customer IDOR Protection on GET /api/customers/:id and GET /api/customers/me
    {
      // Find a customer record that does NOT belong to customer user
      const otherCustomer = await prisma.customer.findFirst({
        where: { userId: null },
      });
      assert(otherCustomer, 'Another customer record without userId must exist for IDOR test');

      // CUSTOMER attempting to view other customer's profile by ID must receive 403
      const idorCustomerRes = await fetch(`${baseUrl}/api/customers/${otherCustomer!.id}`, {
        headers: { Authorization: `Bearer ${customerToken}` },
      });
      assert(idorCustomerRes.status === 403, `Customer GET /api/customers/:otherId expected 403, got ${idorCustomerRes.status}`);
      console.log('  ✓ CUSTOMER is blocked (403) from viewing another customer\'s profile via IDOR');

      // CUSTOMER querying their own profile via /me must succeed (200)
      const myProfileRes = await fetch(`${baseUrl}/api/customers/me`, {
        headers: { Authorization: `Bearer ${customerToken}` },
      });
      assert(myProfileRes.status === 200, `Customer GET /api/customers/me expected 200, got ${myProfileRes.status}`);
      const myProfileData = await myProfileRes.json() as any;
      assert(myProfileData.success === true, 'myProfile should return success: true');
      assert(myProfileData.data.email === customer!.email, `Profile email expected ${customer!.email}, got ${myProfileData.data.email}`);
      console.log('  ✓ CUSTOMER can view their own profile via GET /api/customers/me');
    }

    // 3.3 Verify GET /api/orders scraping protection and IDOR isolation
    {
      // Unauthenticated request must be rejected (401)
      const unauthOrdersRes = await fetch(`${baseUrl}/api/orders`);
      assert(unauthOrdersRes.status === 401, `Unauthenticated GET /api/orders expected 401, got ${unauthOrdersRes.status}`);
      console.log('  ✓ Unauthenticated GET /api/orders is blocked (401 Unauthorized)');

      // Fetch all store orders as OWNER to know total order count
      const allOrdersRes = await fetch(`${baseUrl}/api/orders`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert(allOrdersRes.status === 200, `Owner GET /api/orders expected 200, got ${allOrdersRes.status}`);
      const allOrdersData = await allOrdersRes.json() as any;
      const totalStoreOrders = allOrdersData.data.length;
      assert(totalStoreOrders >= 4, `Expected at least 4 sample orders, got ${totalStoreOrders}`);
      console.log(`  ✓ OWNER accesses all store orders (${totalStoreOrders} orders)`);

      // Find an order belonging to another customer (e.g. ORD-1001, ORD-1002, or ORD-1003)
      const otherOrder = allOrdersData.data.find(
        (o: any) => o.customer?.email !== customer!.email && o.userId !== customer!.id
      );
      assert(otherOrder, 'An order belonging to a different customer must exist');

      // CUSTOMER queries GET /api/orders: must ONLY receive their own orders
      const customerOrdersRes = await fetch(`${baseUrl}/api/orders`, {
        headers: { Authorization: `Bearer ${customerToken}` },
      });
      assert(customerOrdersRes.status === 200, `Customer GET /api/orders expected 200, got ${customerOrdersRes.status}`);
      const customerOrdersData = await customerOrdersRes.json() as any;
      const returnedOrders = customerOrdersData.data;

      // Assert that none of other customer's orders are exposed to this customer
      assert(returnedOrders.length > 0, 'Customer should receive their own orders');
      assert(
        returnedOrders.length < totalStoreOrders,
        `Customer was returned ${returnedOrders.length} orders out of ${totalStoreOrders}! Other customers' orders were leaked!`
      );

      for (const ord of returnedOrders) {
        const belongsToCustomer =
          ord.userId === customer!.id ||
          ord.customer?.userId === customer!.id ||
          ord.customer?.email === customer!.email ||
          ord.customer?.phone === customer!.phone;
        assert(
          belongsToCustomer,
          `CRITICAL PRIVACY VIOLATION: Order #${ord.orderNumber} (customer: ${ord.customer?.name}, phone: ${ord.customer?.phone}) was leaked to unauthorized customer ${customer!.email}!`
        );

        // Verify wholesale costs are stripped from customer response
        for (const it of ord.items) {
          assert(it.costPrice === undefined, `CRITICAL: Item costPrice leaked to customer: ${it.costPrice}`);
        }
      }
      console.log(`  ✓ CUSTOMER receives ONLY their own orders (${returnedOrders.length} orders) - zero leakage of other customers' orders or spending records`);
      console.log('  ✓ Wholesale item costPrice is completely stripped from CUSTOMER order responses');

      // CUSTOMER queries other customer's order by ID (IDOR attack) - must be blocked (403)
      const idorOrderRes = await fetch(`${baseUrl}/api/orders/${otherOrder.id}`, {
        headers: { Authorization: `Bearer ${customerToken}` },
      });
      assert(idorOrderRes.status === 403, `Customer GET /api/orders/:otherOrderId expected 403 Forbidden, got ${idorOrderRes.status}`);
      console.log(`  ✓ CUSTOMER is blocked (403 Forbidden) from viewing another customer's order #${otherOrder.orderNumber} via IDOR`);

      // CUSTOMER queries their own order by ID - must succeed (200)
      const ownOrder = returnedOrders[0];
      const ownOrderRes = await fetch(`${baseUrl}/api/orders/${ownOrder.id}`, {
        headers: { Authorization: `Bearer ${customerToken}` },
      });
      assert(ownOrderRes.status === 200, `Customer GET /api/orders/:ownOrderId expected 200, got ${ownOrderRes.status}`);
      console.log(`  ✓ CUSTOMER can view their own order #${ownOrder.orderNumber} via GET /api/orders/:id`);

      // STAFF queries GET /api/orders - receives all store orders with wholesale costs hidden
      const staffOrdersRes = await fetch(`${baseUrl}/api/orders`, {
        headers: { Authorization: `Bearer ${staffToken}` },
      });
      assert(staffOrdersRes.status === 200, `Staff GET /api/orders expected 200, got ${staffOrdersRes.status}`);
      const staffOrdersData = await staffOrdersRes.json() as any;
      assert(staffOrdersData.data.length === totalStoreOrders, 'Staff should receive all store orders');
      for (const it of staffOrdersData.data[0].items) {
        assert(it.costPrice === undefined, 'Wholesale costPrice should be stripped for STAFF');
      }
      console.log('  ✓ STAFF receives all store orders with wholesale item costPrice stripped');
    }

    // =========================================================================
    // TEST SUITE 4: Specific CORS Whitelist & Origin Protection
    // =========================================================================
    console.log('\n🌐 [TEST SUITE 4] Verifying specific CORS whitelist and origin protection...');
    {
      // 4.1 Permitted origins should receive appropriate CORS headers
      const allowedTestOrigins = [
        'http://localhost:3000',
        'http://127.0.0.1:3000',
        'http://localhost:5173',
      ];

      for (const origin of allowedTestOrigins) {
        const res = await fetch(`${baseUrl}/api/health`, {
          headers: { Origin: origin },
        });
        assert(res.status === 200, `Expected 200 for allowed origin ${origin}, got ${res.status}`);
        const allowOriginHeader = res.headers.get('access-control-allow-origin');
        const allowCredentialsHeader = res.headers.get('access-control-allow-credentials');
        assert(
          allowOriginHeader === origin,
          `Expected Access-Control-Allow-Origin to be ${origin}, got ${allowOriginHeader}`
        );
        assert(
          allowCredentialsHeader === 'true',
          `Expected Access-Control-Allow-Credentials to be 'true', got ${allowCredentialsHeader}`
        );
        console.log(`  ✓ Whitelisted origin ${origin} accepted with proper CORS headers and credentials`);
      }

      // 4.2 Preflight OPTIONS request for permitted origin
      {
        const optionsRes = await fetch(`${baseUrl}/api/orders`, {
          method: 'OPTIONS',
          headers: {
            Origin: 'http://localhost:3000',
            'Access-Control-Request-Method': 'POST',
            'Access-Control-Request-Headers': 'Content-Type, Authorization',
          },
        });
        assert(
          optionsRes.status === 200 || optionsRes.status === 204,
          `Preflight OPTIONS expected 200 or 204, got ${optionsRes.status}`
        );
        assert(
          optionsRes.headers.get('access-control-allow-origin') === 'http://localhost:3000',
          'Preflight should return Access-Control-Allow-Origin matching origin'
        );
        assert(
          optionsRes.headers.get('access-control-allow-credentials') === 'true',
          'Preflight should allow credentials'
        );
        const allowMethods = optionsRes.headers.get('access-control-allow-methods');
        assert(
          allowMethods && allowMethods.includes('POST'),
          `Preflight should allow POST method, got ${allowMethods}`
        );
        console.log('  ✓ Preflight OPTIONS request from whitelisted origin succeeded with allowed methods & headers');
      }

      // 4.3 Unauthorized / Malicious origins must be strictly blocked (403 Forbidden)
      const maliciousOrigins = [
        'https://malicious-attacker.com',
        'http://evil.example.org',
        'http://localhost.attacker.com',
      ];

      for (const badOrigin of maliciousOrigins) {
        const res = await fetch(`${baseUrl}/api/health`, {
          headers: { Origin: badOrigin },
        });
        assert(
          res.status === 403,
          `CRITICAL CORS VULNERABILITY: Malicious origin ${badOrigin} was NOT blocked! Status: ${res.status}`
        );
        const allowOrigin = res.headers.get('access-control-allow-origin');
        assert(
          allowOrigin !== badOrigin,
          `CRITICAL CORS VULNERABILITY: Dynamic origin reflection allowed ${badOrigin}!`
        );
        const body = await res.json() as any;
        assert(
          body.message && body.message.includes('Blocked by CORS policy'),
          `Expected CORS block message, got: ${JSON.stringify(body)}`
        );
        console.log(`  ✓ Malicious origin ${badOrigin} strictly blocked (403 Forbidden - no reflection)`);
      }

      // 4.4 Requests without Origin header (curl, same-origin, server-to-server) must be permitted
      {
        const noOriginRes = await fetch(`${baseUrl}/api/health`);
        assert(noOriginRes.status === 200, `Requests without Origin header expected 200, got ${noOriginRes.status}`);
        console.log('  ✓ Non-CORS requests (no Origin header) connect properly');
      }
    }

    // =========================================================================
    // TEST SUITE 5: SVG Upload Blocking & Stored XSS Prevention (POST /api/upload)
    // =========================================================================
    console.log('\n🛡️ [TEST SUITE 5] Verifying SVG upload blocking & stored XSS prevention...');
    {
      // 5.1 Unauthenticated uploads must be rejected (401)
      const unauthForm = new FormData();
      unauthForm.append('image', new Blob(['fake content'], { type: 'image/png' }), 'test.png');
      const unauthUploadRes = await fetch(`${baseUrl}/api/upload`, {
        method: 'POST',
        body: unauthForm,
      });
      assert(unauthUploadRes.status === 401, `Expected 401 for unauthenticated upload, got ${unauthUploadRes.status}`);
      console.log('  ✓ Unauthenticated POST /api/upload is blocked (401 Unauthorized)');

      // 5.2 CUSTOMER role must be rejected (403 Forbidden)
      const customerForm = new FormData();
      customerForm.append('image', new Blob(['fake content'], { type: 'image/png' }), 'test.png');
      const customerUploadRes = await fetch(`${baseUrl}/api/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${customerToken}` },
        body: customerForm,
      });
      assert(customerUploadRes.status === 403, `Expected 403 for CUSTOMER upload, got ${customerUploadRes.status}`);
      console.log('  ✓ CUSTOMER role is blocked (403 Forbidden) from uploading files (POST /api/upload)');

      // 5.3 Attempting to upload an SVG file must be strictly blocked (400 Bad Request)
      const svgPayload = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert("XSS")</script></svg>';
      const svgForm = new FormData();
      svgForm.append('image', new Blob([svgPayload], { type: 'image/svg+xml' }), 'malicious.svg');
      const svgUploadRes = await fetch(`${baseUrl}/api/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${staffToken}` },
        body: svgForm,
      });
      assert(
        svgUploadRes.status === 400,
        `CRITICAL STORED XSS VULNERABILITY: SVG file was NOT blocked! Status: ${svgUploadRes.status}`
      );
      const svgBody = await svgUploadRes.json() as any;
      assert(svgBody.success === false, 'SVG upload response should have success: false');
      console.log('  ✓ Direct SVG file upload (.svg) is strictly blocked (400 Bad Request)');

      // 5.4 SVG content disguised as a PNG/JPG must be blocked by magic bytes validation (400 Bad Request)
      const disguisedSvgForm = new FormData();
      disguisedSvgForm.append('image', new Blob([svgPayload], { type: 'image/png' }), 'sneaky_xss.png');
      const disguisedRes = await fetch(`${baseUrl}/api/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${staffToken}` },
        body: disguisedSvgForm,
      });
      assert(
        disguisedRes.status === 400,
        `CRITICAL STORED XSS VULNERABILITY: Disguised SVG payload was NOT rejected by magic bytes! Status: ${disguisedRes.status}`
      );
      const disguisedBody = await disguisedRes.json() as any;
      assert(disguisedBody.success === false, 'Disguised upload response should have success: false');
      console.log('  ✓ Disguised SVG file (named sneaky_xss.png with script content) blocked by magic bytes validation');

      // 5.5 Legitimate PNG image upload must succeed (200 OK) and connect properly
      // Real PNG magic bytes: 89 50 4E 47 0D 0A 1A 0A followed by IHDR chunk
      const validPngBytes = new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
        0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
        0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
        0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
        0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
        0x42, 0x60, 0x82,
      ]);
      const validPngForm = new FormData();
      validPngForm.append('image', new Blob([validPngBytes], { type: 'image/png' }), 'legit_rice.png');
      const validUploadRes = await fetch(`${baseUrl}/api/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${staffToken}` },
        body: validPngForm,
      });
      assert(validUploadRes.status === 200, `Expected 200 for valid PNG upload, got ${validUploadRes.status}`);
      const validUploadData = await validUploadRes.json() as any;
      assert(validUploadData.success === true, 'Upload should have success: true');
      assert(typeof validUploadData.url === 'string' && validUploadData.url.startsWith('/uploads/'), 'Upload should return public /uploads/ URL');
      console.log(`  ✓ Legitimate PNG uploaded successfully by STAFF (${validUploadData.url})`);

      // 5.6 Verify static serving of uploaded file
      const fetchUploadedRes = await fetch(`${baseUrl}${validUploadData.url}`);
      assert(fetchUploadedRes.status === 200, `Expected 200 fetching uploaded image, got ${fetchUploadedRes.status}`);
      assert(
        fetchUploadedRes.headers.get('x-content-type-options') === 'nosniff',
        'Uploaded static images should have X-Content-Type-Options: nosniff'
      );
      console.log('  ✓ Uploaded image is properly served statically with nosniff security header');
    }

    // =========================================================================
    // TEST SUITE 6: Atomic POS Checkout & Stock Deduction (prisma.$transaction)
    // =========================================================================
    console.log('\n⚛️ [TEST SUITE 6] Verifying atomic POS checkout & rollback via prisma.$transaction...');
    {
      const businessId = owner!.businessId!;
      // Find two products for testing atomic rollback
      const products = await prisma.product.findMany({
        where: { businessId, isArchived: false, quantity: { gt: 10 } },
        take: 2,
      });
      assert(products.length >= 2, 'At least 2 test products required for transaction test');
      const [prodA, prodB] = products;
      const initialQtyA = prodA.quantity;
      const initialQtyB = prodB.quantity;

      // 6.1 Multi-item checkout where second item exceeds stock: entire transaction must roll back
      const failedCheckoutRes = await fetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${staffToken}`,
        },
        body: JSON.stringify({
          items: [
            { productId: prodA.id, quantity: 2 }, // valid (2 <= initialQtyA)
            { productId: prodB.id, quantity: initialQtyB + 999 }, // invalid (exceeds stock!)
          ],
          paymentMethod: 'CASH',
        }),
      });

      assert(
        failedCheckoutRes.status === 400,
        `Expected 400 when checkout item exceeds stock, got ${failedCheckoutRes.status}`
      );
      const failedBody = await failedCheckoutRes.json() as any;
      assert(failedBody.success === false, 'Failed checkout should have success: false');
      assert(
        failedBody.message.includes('Insufficient stock'),
        `Expected Insufficient stock error, got ${failedBody.message}`
      );

      // Verify that Product A's quantity was NOT decremented (atomic rollback!)
      const refreshedProdA = await prisma.product.findUnique({ where: { id: prodA.id } });
      const refreshedProdB = await prisma.product.findUnique({ where: { id: prodB.id } });
      assert(
        refreshedProdA?.quantity === initialQtyA,
        `TRANSACTION FAILURE: Product A quantity was decremented despite rollback! Expected ${initialQtyA}, got ${refreshedProdA?.quantity}`
      );
      assert(
        refreshedProdB?.quantity === initialQtyB,
        `TRANSACTION FAILURE: Product B quantity changed! Expected ${initialQtyB}, got ${refreshedProdB?.quantity}`
      );
      console.log('  ✓ Multi-item checkout failure rolled back cleanly: zero lost stock, zero partial order creation');

      // 6.2 Valid checkout: atomically creates order, order items, payments, stock decrements, and inventory log
      const buyQtyA = 3;
      const validCheckoutRes = await fetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${staffToken}`,
        },
        body: JSON.stringify({
          customerName: 'Atomic Test Customer',
          customerPhone: '+91 99009 88776',
          items: [{ productId: prodA.id, quantity: buyQtyA }],
          paymentMethod: 'CASH',
        }),
      });

      assert(validCheckoutRes.status === 201, `Expected 201 for valid checkout, got ${validCheckoutRes.status}`);
      const validCheckoutData = await validCheckoutRes.json() as any;
      const newOrder = validCheckoutData.data;
      assert(newOrder.orderNumber, 'Order must have orderNumber');
      assert(newOrder.payments && newOrder.payments.length > 0, 'Order must have payment recorded');

      // Verify Product A quantity was atomically decremented
      const postBuyProdA = await prisma.product.findUnique({ where: { id: prodA.id } });
      assert(
        postBuyProdA?.quantity === initialQtyA - buyQtyA,
        `Expected post-checkout quantity ${initialQtyA - buyQtyA}, got ${postBuyProdA?.quantity}`
      );

      // Verify SALE transaction was logged in inventoryTransaction
      const saleTx = await prisma.inventoryTransaction.findFirst({
        where: { referenceId: newOrder.id, type: 'SALE' },
      });
      assert(saleTx, 'Inventory SALE transaction must be atomically logged with order referenceId');
      assert(saleTx?.quantityDelta === -buyQtyA, `Expected quantityDelta ${-buyQtyA}, got ${saleTx?.quantityDelta}`);
      console.log(`  ✓ Valid checkout committed atomically: Order #${newOrder.orderNumber}, stock decremented to ${postBuyProdA?.quantity}, SALE transaction logged`);

      // 6.3 Atomic Order Cancellation and Inventory Restoration
      const cancelRes = await fetch(`${baseUrl}/api/orders/${newOrder.id}/status`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${staffToken}`,
        },
        body: JSON.stringify({ status: 'CANCELLED' }),
      });
      assert(cancelRes.status === 200, `Expected 200 on order cancel, got ${cancelRes.status}`);

      // Verify stock was restored back to initialQtyA
      const restoredProdA = await prisma.product.findUnique({ where: { id: prodA.id } });
      assert(
        restoredProdA?.quantity === initialQtyA,
        `Expected restored quantity ${initialQtyA}, got ${restoredProdA?.quantity}`
      );

      // Verify ADJUSTMENT transaction was logged
      const cancelTx = await prisma.inventoryTransaction.findFirst({
        where: { referenceId: newOrder.id, type: 'ADJUSTMENT' },
      });
      assert(cancelTx, 'Inventory ADJUSTMENT transaction must be logged for cancellation');
      console.log(`  ✓ Atomic order cancellation: stock restored to ${restoredProdA?.quantity} with ADJUSTMENT transaction logged`);
    }

    // =========================================================================
    // TEST SUITE 7: Verify orderItem.deleteMany is removed & historical orders protected
    // =========================================================================
    console.log('\n🛡️ [TEST SUITE 7] Verifying bin permanent deletion accounting protections...');
    {
      // 7.1 Verify that a product linked to an existing order CANNOT be permanently deleted
      const anyOrderItem = await prisma.orderItem.findFirst();
      assert(anyOrderItem, 'An existing orderItem must exist in the database for this test');
      const protectedProductId = anyOrderItem.productId;
      const protectedProduct = await prisma.product.findUnique({ where: { id: protectedProductId } });
      assert(protectedProduct, 'Product referenced by orderItem must exist');

      // Move product to bin (archived)
      await prisma.product.update({
        where: { id: protectedProductId },
        data: { isArchived: true, archivedAt: new Date() },
      });

      // Attempt to permanently delete as OWNER
      const deleteAttemptRes = await fetch(`${baseUrl}/api/bin/${protectedProductId}`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`,
        },
      });

      assert(
        deleteAttemptRes.status === 400,
        `Expected 400 Bad Request when attempting to hard-delete product with orders, got ${deleteAttemptRes.status}`
      );
      const deleteAttemptData = await deleteAttemptRes.json() as any;
      assert(deleteAttemptData.success === false, 'Response must have success: false');
      assert(
        deleteAttemptData.message && deleteAttemptData.message.includes('historical sales order'),
        `Expected error message referencing historical sales orders, got "${deleteAttemptData.message}"`
      );

      // Verify that the orderItem STILL exists in the database
      const orderItemStillExists = await prisma.orderItem.findFirst({
        where: { productId: protectedProductId },
      });
      assert(orderItemStillExists, 'CRITICAL: orderItem MUST NOT be deleted when permanent bin deletion is attempted!');

      // Verify that the product STILL exists in the database
      const productStillExists = await prisma.product.findUnique({
        where: { id: protectedProductId },
      });
      assert(productStillExists, 'CRITICAL: Product linked to orders MUST NOT be hard-deleted from database');
      console.log(`  ✓ Product "${protectedProduct.name}" with prior orders is protected from deletion (400 rejected, orderItems intact)`);

      // 7.2 Verify that GET /api/bin returns _count with orderItems count
      const binListRes = await fetch(`${baseUrl}/api/bin`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert(binListRes.status === 200, `Expected 200 from GET /api/bin, got ${binListRes.status}`);
      const binListData = await binListRes.json() as any;
      const foundArchivedItem = binListData.data.find((p: any) => p.id === protectedProductId);
      assert(foundArchivedItem, 'Archived product must appear in GET /api/bin response');
      assert(
        foundArchivedItem._count && typeof foundArchivedItem._count.orderItems === 'number',
        'Archived product must include _count.orderItems in response'
      );
      assert(
        foundArchivedItem._count.orderItems > 0,
        `Expected _count.orderItems > 0, got ${foundArchivedItem._count.orderItems}`
      );
      console.log(`  ✓ GET /api/bin properly returns _count.orderItems = ${foundArchivedItem._count.orderItems} for client protection badges`);

      // Restore product state so it doesn't affect subsequent test runs
      await prisma.product.update({
        where: { id: protectedProductId },
        data: { isArchived: false, archivedAt: null },
      });

      // 7.3 Verify that a product with 0 historical orders CAN be safely permanently deleted
      const testUnrefProduct = await prisma.product.create({
        data: {
          businessId: owner!.businessId!,
          name: 'Purgeable Test Item 123',
          unitType: 'PIECE',
          sellingPrice: 50,
          purchasePrice: 30,
          quantity: 10,
          isArchived: true,
          archivedAt: new Date(),
        },
      });

      const purgeRes = await fetch(`${baseUrl}/api/bin/${testUnrefProduct.id}`, {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken}`,
        },
      });

      assert(purgeRes.status === 200, `Expected 200 when deleting unreferenced item, got ${purgeRes.status}`);
      const purgeData = await purgeRes.json() as any;
      assert(purgeData.success === true, 'Purge response must have success: true');

      const purgedInDb = await prisma.product.findUnique({ where: { id: testUnrefProduct.id } });
      assert(purgedInDb === null, 'Unreferenced test product must be permanently removed from DB');
      console.log('  ✓ Product with 0 historical orders can be permanently purged safely without affecting orderItem table');
    }

    // =========================================================================
    // TEST SUITE 8: Verifying scoped orderNumber compound uniqueness and collision-free format
    // =========================================================================
    console.log('\n📦 [TEST SUITE 8] Verifying scoped orderNumber compound uniqueness and collision-free format...');
    {
      // 8.1 Create an order via POS and verify collision-free format ORD-YYYYMMDD-XXXX
      const availableProd = await prisma.product.findFirst({
        where: { businessId: owner!.businessId!, isArchived: false, quantity: { gt: 2 } },
      });
      assert(availableProd, 'Available product required for order format test');

      const posOrderRes = await fetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${staffToken}`,
        },
        body: JSON.stringify({
          customerName: 'Suresh Patil',
          customerPhone: '+91 98450 99881',
          items: [{ productId: availableProd.id, quantity: 1 }],
          paymentMethod: 'UPI',
        }),
      });

      assert(posOrderRes.status === 201, `Expected 201 on order creation, got ${posOrderRes.status}`);
      const posOrderData = (await posOrderRes.json()) as any;
      const createdOrder = posOrderData.data;

      // Assert collision-free format: ORD-YYYYMMDD-XXXX (4+ alphanumeric chars)
      const orderFormatRegex = /^ORD-\d{8}-[A-Z0-9]{4,}$/;
      assert(
        orderFormatRegex.test(createdOrder.orderNumber),
        `Order number "${createdOrder.orderNumber}" does not match collision-free pattern ${orderFormatRegex}`
      );
      console.log(`  ✓ POS order generated collision-free orderNumber: ${createdOrder.orderNumber}`);

      // 8.2 Verify proper connecting: Lookup order by orderNumber AND by id
      const fetchByIdRes = await fetch(`${baseUrl}/api/orders/${createdOrder.id}`, {
        headers: { Authorization: `Bearer ${staffToken}` },
      });
      assert(fetchByIdRes.status === 200, `Expected 200 when connecting to order by id, got ${fetchByIdRes.status}`);
      const fetchedById = (await fetchByIdRes.json()) as any;
      assert(fetchedById.data.orderNumber === createdOrder.orderNumber, 'Order fetched by id must match created orderNumber');

      const fetchByNumberRes = await fetch(`${baseUrl}/api/orders/${createdOrder.orderNumber}`, {
        headers: { Authorization: `Bearer ${staffToken}` },
      });
      assert(fetchByNumberRes.status === 200, `Expected 200 when connecting to order by orderNumber, got ${fetchByNumberRes.status}`);
      const fetchedByNumber = (await fetchByNumberRes.json()) as any;
      assert(fetchedByNumber.data.id === createdOrder.id, 'Order fetched by orderNumber must match created order id');
      assert(fetchedByNumber.data.customer?.phone === '+91 98450 99881', 'Order customer relation must connect properly');
      assert(fetchedByNumber.data.items?.length === 1, 'Order items relation must connect properly');
      assert(fetchedByNumber.data.payments?.length === 1, 'Order payments relation must connect properly');
      console.log(`  ✓ Order connects properly by ID and by orderNumber with full customer, items, and payments relations`);

      // 8.3 Multi-tenant compound uniqueness: Two businesses CAN share the same orderNumber
      const businessAId = owner!.businessId!;
      // Create a temporary second business
      const secondBusiness = await prisma.business.create({
        data: {
          ownerId: owner!.id,
          name: 'Store Two Provisions',
          email: `store2_${Date.now()}@kirana.in`,
          phone: '+91 80 9999 8888',
          location: 'Jayanagar, Bengaluru',
        },
      });

      const sharedOrderNumber = `ORD-MULTI-${Date.now().toString().slice(-6)}`;

      // Create order with sharedOrderNumber in Business A
      const orderInBizA = await prisma.order.create({
        data: {
          businessId: businessAId,
          orderNumber: sharedOrderNumber,
          totalAmount: 150,
          status: 'CONFIRMED',
        },
      });

      // Create order with the EXACT SAME orderNumber in Business B
      // Under global uniqueness, this would throw a unique constraint error.
      // Under compound uniqueness @@unique([businessId, orderNumber]), this succeeds!
      const orderInBizB = await prisma.order.create({
        data: {
          businessId: secondBusiness.id,
          orderNumber: sharedOrderNumber,
          totalAmount: 250,
          status: 'CONFIRMED',
        },
      });

      assert(orderInBizA.id !== orderInBizB.id, 'Orders must have different IDs');
      assert(orderInBizA.orderNumber === orderInBizB.orderNumber, 'Both orders must have the exact same orderNumber');
      console.log(`  ✓ Multi-tenant compound uniqueness verified: Store 1 and Store 2 both have order #${sharedOrderNumber} without collision`);

      // 8.4 Enforce compound uniqueness: Duplicate orderNumber within SAME business must be rejected
      let duplicateThrewError = false;
      try {
        await prisma.order.create({
          data: {
            businessId: businessAId,
            orderNumber: sharedOrderNumber, // Duplicate in business A!
            totalAmount: 300,
            status: 'CONFIRMED',
          },
        });
      } catch (err: any) {
        duplicateThrewError = true;
        assert(
          err.code === 'P2002',
          `Expected Prisma unique constraint violation P2002, got code ${err.code}: ${err.message}`
        );
      }
      assert(duplicateThrewError, 'CRITICAL: Inserting duplicate orderNumber in the SAME business MUST violate unique constraint');
      console.log('  ✓ Compound uniqueness strictly enforced: Duplicate orderNumber within the same business rejected with P2002');

      // Clean up test orders and second business
      await prisma.order.delete({ where: { id: orderInBizA.id } });
      await prisma.order.delete({ where: { id: orderInBizB.id } });
      await prisma.business.delete({ where: { id: secondBusiness.id } });
      console.log('  ✓ Cleaned up multi-tenant test orders and secondary business');
    }

    // =========================================================================
    // TEST SUITE 9: Verifying non-negative numeric bounds on prices, quantities, and inventory
    // =========================================================================
    console.log('\n🔢 [TEST SUITE 9] Verifying non-negative numeric bounds on prices, quantities, and inventory...');
    {
      // 9.1 Product Creation Bounds
      // 9.1.1 Negative sellingPrice rejected
      const negSellingRes = await fetch(`${baseUrl}/api/products`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ name: 'Neg Selling Item', sellingPrice: -10, quantity: 5 }),
      });
      assert(negSellingRes.status === 400, `Expected 400 for negative sellingPrice, got ${negSellingRes.status}`);
      const negSellingData = (await negSellingRes.json()) as any;
      assert(negSellingData.success === false, 'Expected success: false for negative sellingPrice');
      console.log('  ✓ POST /api/products rejects negative sellingPrice (-10) with 400 Bad Request');

      // 9.1.2 Negative purchasePrice rejected
      const negPurchaseRes = await fetch(`${baseUrl}/api/products`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ name: 'Neg Purchase Item', sellingPrice: 50, purchasePrice: -15, quantity: 5 }),
      });
      assert(negPurchaseRes.status === 400, `Expected 400 for negative purchasePrice, got ${negPurchaseRes.status}`);
      console.log('  ✓ POST /api/products rejects negative purchasePrice (-15) with 400 Bad Request');

      // 9.1.3 Negative initial quantity rejected
      const negQtyRes = await fetch(`${baseUrl}/api/products`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ name: 'Neg Qty Item', sellingPrice: 50, quantity: -5 }),
      });
      assert(negQtyRes.status === 400, `Expected 400 for negative quantity, got ${negQtyRes.status}`);
      console.log('  ✓ POST /api/products rejects negative initial quantity (-5) with 400 Bad Request');

      // 9.1.4 Negative reorderLevel rejected
      const negReorderRes = await fetch(`${baseUrl}/api/products`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ name: 'Neg Reorder Item', sellingPrice: 50, quantity: 5, reorderLevel: -2 }),
      });
      assert(negReorderRes.status === 400, `Expected 400 for negative reorderLevel, got ${negReorderRes.status}`);
      console.log('  ✓ POST /api/products rejects negative reorderLevel (-2) with 400 Bad Request');

      // 9.1.5 Non-numeric inputs rejected
      const nanRes = await fetch(`${baseUrl}/api/products`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ name: 'NaN Item', sellingPrice: 'not-a-number', quantity: 5 }),
      });
      assert(nanRes.status === 400, `Expected 400 for non-numeric sellingPrice, got ${nanRes.status}`);
      console.log('  ✓ POST /api/products rejects non-numeric price with 400 Bad Request');

      // 9.1.6 Boundary value 0 is permitted (e.g., zero cost or zero initial stock)
      const zeroBoundRes = await fetch(`${baseUrl}/api/products`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({
          name: 'Zero Bound Test Item',
          sellingPrice: 10,
          purchasePrice: 0,
          quantity: 0,
          reorderLevel: 0,
        }),
      });
      assert(zeroBoundRes.status === 201, `Expected 201 for valid zero bounds, got ${zeroBoundRes.status}`);
      const zeroBoundData = (await zeroBoundRes.json()) as any;
      const createdBoundProduct = zeroBoundData.data;
      assert(createdBoundProduct.quantity === 0, 'Zero quantity should be accepted');
      console.log('  ✓ POST /api/products permits valid zero boundary (0 quantity, 0 cost, 0 reorder level)');

      // 9.2 Product Update Bounds
      // 9.2.1 PUT rejects negative sellingPrice
      const putNegSellingRes = await fetch(`${baseUrl}/api/products/${createdBoundProduct.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ sellingPrice: -25 }),
      });
      assert(putNegSellingRes.status === 400, `Expected 400 on PUT negative sellingPrice, got ${putNegSellingRes.status}`);
      console.log('  ✓ PUT /api/products/:id rejects negative sellingPrice with 400 Bad Request');

      // 9.2.2 PUT rejects negative quantity
      const putNegQtyRes = await fetch(`${baseUrl}/api/products/${createdBoundProduct.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ quantity: -10 }),
      });
      assert(putNegQtyRes.status === 400, `Expected 400 on PUT negative quantity, got ${putNegQtyRes.status}`);
      console.log('  ✓ PUT /api/products/:id rejects negative quantity with 400 Bad Request');

      // 9.3 Inventory Stock-In Bounds
      // 9.3.1 Stock-in rejects negative quantity
      const negStockInQtyRes = await fetch(`${baseUrl}/api/inventory/stock-in`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ productId: createdBoundProduct.id, quantity: -5 }),
      });
      assert(negStockInQtyRes.status === 400, `Expected 400 for negative stock-in qty, got ${negStockInQtyRes.status}`);
      console.log('  ✓ POST /api/inventory/stock-in rejects negative quantity with 400 Bad Request');

      // 9.3.2 Stock-in rejects zero quantity
      const zeroStockInQtyRes = await fetch(`${baseUrl}/api/inventory/stock-in`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ productId: createdBoundProduct.id, quantity: 0 }),
      });
      assert(zeroStockInQtyRes.status === 400, `Expected 400 for zero stock-in qty, got ${zeroStockInQtyRes.status}`);
      console.log('  ✓ POST /api/inventory/stock-in rejects zero quantity with 400 Bad Request');

      // 9.3.3 Stock-in rejects negative cost price
      const negStockInCostRes = await fetch(`${baseUrl}/api/inventory/stock-in`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ productId: createdBoundProduct.id, quantity: 10, costPrice: -30 }),
      });
      assert(negStockInCostRes.status === 400, `Expected 400 for negative costPrice, got ${negStockInCostRes.status}`);
      console.log('  ✓ POST /api/inventory/stock-in rejects negative costPrice with 400 Bad Request');

      // 9.3.4 Valid stock-in succeeds and updates quantity
      const validStockInRes = await fetch(`${baseUrl}/api/inventory/stock-in`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ productId: createdBoundProduct.id, quantity: 20, costPrice: 8 }),
      });
      assert(validStockInRes.status === 200, `Expected 200 for valid stock-in, got ${validStockInRes.status}`);
      const validStockInData = (await validStockInRes.json()) as any;
      assert(validStockInData.data.product.quantity === 20, 'Stock-in should increase quantity to 20');
      console.log('  ✓ POST /api/inventory/stock-in successfully replenished 20 units');

      // 9.4 Inventory Stock Adjustment Bounds & Connecting
      // 9.4.1 Adjustment exceeding available stock is rejected
      const overAdjustRes = await fetch(`${baseUrl}/api/inventory/adjust`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ productId: createdBoundProduct.id, delta: -35, reason: 'Damaged stock' }),
      });
      assert(overAdjustRes.status === 400, `Expected 400 when adjustment exceeds stock, got ${overAdjustRes.status}`);
      const overAdjustData = (await overAdjustRes.json()) as any;
      assert(
        overAdjustData.message && overAdjustData.message.includes('negative stock'),
        `Expected error message referencing negative stock, got "${overAdjustData.message}"`
      );
      console.log('  ✓ POST /api/inventory/adjust strictly blocks adjustments resulting in negative stock (-35 on stock of 20)');

      // 9.4.2 Adjustment connecting via quantityDelta (client format)
      const clientAdjustRes = await fetch(`${baseUrl}/api/inventory/adjust`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ productId: createdBoundProduct.id, quantityDelta: -5, reason: 'Expired stock' }),
      });
      assert(clientAdjustRes.status === 200, `Expected 200 for client-connected adjustment, got ${clientAdjustRes.status}`);
      const clientAdjustData = (await clientAdjustRes.json()) as any;
      assert(clientAdjustData.data.product.quantity === 15, `Expected quantity 15, got ${clientAdjustData.data.product.quantity}`);
      console.log('  ✓ POST /api/inventory/adjust connects properly via quantityDelta (client payload format)');

      // 9.4.3 Adjustment connecting via delta (standard format)
      const stdAdjustRes = await fetch(`${baseUrl}/api/inventory/adjust`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ productId: createdBoundProduct.id, delta: 10, reason: 'Audited found stock' }),
      });
      assert(stdAdjustRes.status === 200, `Expected 200 for delta adjustment, got ${stdAdjustRes.status}`);
      const stdAdjustData = (await stdAdjustRes.json()) as any;
      assert(stdAdjustData.data.product.quantity === 25, `Expected quantity 25, got ${stdAdjustData.data.product.quantity}`);
      console.log('  ✓ POST /api/inventory/adjust connects properly via delta');

      // 9.5 Order Checkout Discount Bounds
      // 9.5.1 Order checkout rejects negative discountAmount
      const negDiscountRes = await fetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({
          items: [{ productId: createdBoundProduct.id, quantity: 1 }],
          discountAmount: -20,
          paymentMethod: 'CASH',
        }),
      });
      assert(negDiscountRes.status === 400, `Expected 400 for negative discountAmount, got ${negDiscountRes.status}`);
      console.log('  ✓ POST /api/orders rejects negative discountAmount (-20) with 400 Bad Request');

      // Clean up test product
      await prisma.inventoryTransaction.deleteMany({ where: { productId: createdBoundProduct.id } });
      await prisma.product.delete({ where: { id: createdBoundProduct.id } });
      console.log('  ✓ Cleaned up numeric bounds verification product and transactions');
    }

    // =========================================================================
    // TEST SUITE 10: Verifying GET /api/reports/export-csv route
    // =========================================================================
    console.log('\n📊 [TEST SUITE 10] Verifying GET /api/reports/export-csv route...');
    {
      // 10.1 Unauthenticated request is blocked (401)
      const unauthExportRes = await fetch(`${baseUrl}/api/reports/export-csv`);
      assert(unauthExportRes.status === 401, `Expected 401 for unauthenticated export-csv, got ${unauthExportRes.status}`);
      console.log('  ✓ Unauthenticated GET /api/reports/export-csv is blocked (401 Unauthorized)');

      // 10.2 CUSTOMER role is blocked (403)
      const custExportRes = await fetch(`${baseUrl}/api/reports/export-csv`, {
        headers: { Authorization: `Bearer ${customerToken}` },
      });
      assert(custExportRes.status === 403, `Expected 403 for customer export-csv, got ${custExportRes.status}`);
      console.log('  ✓ CUSTOMER role is strictly blocked (403 Forbidden) from exporting financial CSV');

      // 10.3 STAFF role is blocked (403 - Owner-only financial export)
      const staffExportRes = await fetch(`${baseUrl}/api/reports/export-csv`, {
        headers: { Authorization: `Bearer ${staffToken}` },
      });
      assert(staffExportRes.status === 403, `Expected 403 for staff export-csv, got ${staffExportRes.status}`);
      console.log('  ✓ STAFF role is strictly blocked (403 Forbidden) from owner-only CSV export');

      // 10.4 OWNER role exports valid CSV via Authorization header
      const ownerExportRes = await fetch(`${baseUrl}/api/reports/export-csv`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert(ownerExportRes.status === 200, `Expected 200 for owner export-csv, got ${ownerExportRes.status}`);
      const contentType = ownerExportRes.headers.get('content-type');
      assert(contentType && contentType.includes('text/csv'), `Expected text/csv content-type, got "${contentType}"`);
      const contentDisposition = ownerExportRes.headers.get('content-disposition');
      assert(
        contentDisposition && contentDisposition.includes('attachment; filename='),
        `Expected attachment content-disposition, got "${contentDisposition}"`
      );

      const csvContent = await ownerExportRes.text();
      const expectedHeader = 'Order Number,Date,Customer Name,Customer Phone,Items,Total Amount,Status,Payment Method';
      assert(csvContent.startsWith(expectedHeader), `CSV must start with expected headers. Got:\n${csvContent.slice(0, 150)}`);
      assert(csvContent.includes('ORD-'), 'CSV must contain store order records');
      console.log('  ✓ OWNER exports sales CSV with proper text/csv headers, attachment disposition, and formatted columns');

      // 10.5 Direct browser link download using query param token
      const queryTokenRes = await fetch(`${baseUrl}/api/reports/export-csv?token=${ownerToken}`);
      assert(queryTokenRes.status === 200, `Expected 200 for token in query parameter, got ${queryTokenRes.status}`);
      const queryTokenCsv = await queryTokenRes.text();
      assert(queryTokenCsv.startsWith(expectedHeader), 'Direct browser query token request must return valid CSV');
      console.log('  ✓ Direct link authentication via ?token=... connects and exports successfully');

      // 10.6 Timeframe filter parameters
      const timeframeExportRes = await fetch(`${baseUrl}/api/reports/export-csv?timeframe=monthly`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert(timeframeExportRes.status === 200, `Expected 200 for timeframe filtered export, got ${timeframeExportRes.status}`);
      const timeframeCsv = await timeframeExportRes.text();
      assert(timeframeCsv.startsWith(expectedHeader), 'Filtered export must return valid CSV');
      console.log('  ✓ GET /api/reports/export-csv properly filters by timeframe and date range');
    }

    // =========================================================================
    // TEST SUITE 11: Verifying Owner and Staff multi-identifier login (Email, Phone, CUID)
    // =========================================================================
    console.log('\n🔑 [TEST SUITE 11] Verifying Owner and Staff multi-identifier login (Email, Phone, CUID)...');
    {
      const validPassword = 'Password@123';

      // 11.1 Owner Login via Owner Email
      const ownerEmailLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: owner!.email, password: validPassword, role: 'OWNER' }),
      });
      assert(ownerEmailLogin.status === 200, `Expected 200 for owner login via email, got ${ownerEmailLogin.status}`);
      const ownerEmailData = (await ownerEmailLogin.json()) as any;
      assert(ownerEmailData.data.user.role === 'OWNER', 'Expected user role OWNER');
      assert(ownerEmailData.data.token, 'Expected JWT token in login response');
      console.log(`  ✓ OWNER logs in successfully using Email (${owner!.email})`);

      // 11.2 Owner Login via Owner Phone
      assert(owner!.phone, 'Owner test account must have phone set');
      const ownerPhoneLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: owner!.phone, password: validPassword, role: 'OWNER' }),
      });
      assert(ownerPhoneLogin.status === 200, `Expected 200 for owner login via phone, got ${ownerPhoneLogin.status}`);
      console.log(`  ✓ OWNER logs in successfully using Phone (${owner!.phone})`);

      // 11.3 Owner Login via Phone Digits only (e.g. 9845012345)
      const digitsPhone = owner!.phone!.replace(/\D/g, '').slice(-10);
      const ownerDigitsLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: digitsPhone, password: validPassword, role: 'OWNER' }),
      });
      assert(ownerDigitsLogin.status === 200, `Expected 200 for owner login via 10-digit phone, got ${ownerDigitsLogin.status}`);
      console.log(`  ✓ OWNER logs in successfully using 10-digit mobile number (${digitsPhone})`);

      // 11.4 Owner Login via Business ID (CUID)
      assert(owner!.businessId, 'Owner test account must have businessId set');
      const ownerCuidLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: owner!.businessId, password: validPassword, role: 'OWNER' }),
      });
      assert(ownerCuidLogin.status === 200, `Expected 200 for owner login via Business CUID, got ${ownerCuidLogin.status}`);
      console.log(`  ✓ OWNER logs in successfully using Business CUID (${owner!.businessId})`);

      // 11.5 Staff Login via Staff Email
      const staffEmailLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: staff!.email, password: validPassword, role: 'STAFF' }),
      });
      assert(staffEmailLogin.status === 200, `Expected 200 for staff login via email, got ${staffEmailLogin.status}`);
      const staffEmailData = (await staffEmailLogin.json()) as any;
      assert(staffEmailData.data.user.role === 'STAFF', 'Expected user role STAFF');
      console.log(`  ✓ STAFF logs in successfully using Email (${staff!.email})`);

      // 11.6 Staff Login via Staff Phone
      assert(staff!.phone, 'Staff test account must have phone set');
      const staffPhoneLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: staff!.phone, password: validPassword, role: 'STAFF' }),
      });
      assert(staffPhoneLogin.status === 200, `Expected 200 for staff login via phone, got ${staffPhoneLogin.status}`);
      console.log(`  ✓ STAFF logs in successfully using Phone (${staff!.phone})`);

      // 11.7 Staff Login via Staff User CUID
      const staffCuidLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: staff!.id, password: validPassword, role: 'STAFF' }),
      });
      assert(staffCuidLogin.status === 200, `Expected 200 for staff login via User CUID, got ${staffCuidLogin.status}`);
      console.log(`  ✓ STAFF logs in successfully using Staff Account ID (${staff!.id})`);

      // 11.8 Cross-Role Protection: Staff cannot sign in as OWNER
      const staffAsOwnerLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: staff!.email, password: validPassword, role: 'OWNER' }),
      });
      assert(staffAsOwnerLogin.status === 401, `Expected 401 when staff attempts owner login, got ${staffAsOwnerLogin.status}`);
      console.log('  ✓ Cross-role login strictly prevented: STAFF credentials rejected for OWNER role (401)');

      // 11.9 Invalid Password Rejected
      const invalidPassLogin = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier: owner!.email, password: 'WrongPassword123!', role: 'OWNER' }),
      });
      assert(invalidPassLogin.status === 401, `Expected 401 for wrong password, got ${invalidPassLogin.status}`);
      console.log('  ✓ Invalid password rejected with 401 Unauthorized');
    }

    // =========================================================================
    // TEST SUITE 12: Verifying promotional offers connection to POS checkout
    // =========================================================================
    console.log('\n🏷️ [TEST SUITE 12] Verifying promotional offers connection to POS checkout...');
    {
      const businessId = owner!.businessId!;
      const availableProd = await prisma.product.findFirst({
        where: { businessId, isArchived: false, quantity: { gt: 5 } },
      });
      assert(availableProd, 'Available product required for offer checkout tests');

      // 12.1 Non-existent offerId rejected (404)
      const fakeOfferRes = await fetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({
          items: [{ productId: availableProd.id, quantity: 1 }],
          offerId: 'cuidnonexistentoffer12345678',
        }),
      });
      assert(fakeOfferRes.status === 404, `Expected 404 for non-existent offer, got ${fakeOfferRes.status}`);
      console.log('  ✓ Checkout with non-existent offerId rejected with 404 Not Found');

      // 12.2 Inactive offer rejected (400)
      const inactiveOffer = await prisma.offer.create({
        data: {
          businessId,
          title: 'Inactive Flash Sale',
          discountType: 'PERCENTAGE',
          discountValue: 20,
          startDate: new Date(Date.now() - 86400000),
          endDate: new Date(Date.now() + 86400000),
          isActive: false,
        },
      });

      const inactiveOfferRes = await fetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({
          items: [{ productId: availableProd.id, quantity: 1 }],
          offerId: inactiveOffer.id,
        }),
      });
      assert(inactiveOfferRes.status === 400, `Expected 400 for inactive offer, got ${inactiveOfferRes.status}`);
      console.log('  ✓ Checkout with inactive offer rejected with 400 Bad Request');

      // 12.3 Expired offer rejected (400)
      const expiredOffer = await prisma.offer.create({
        data: {
          businessId,
          title: 'Yesterday Diwali Special',
          discountType: 'FIXED_AMOUNT',
          discountValue: 50,
          startDate: new Date(Date.now() - 172800000), // 2 days ago
          endDate: new Date(Date.now() - 86400000),   // 1 day ago (expired)
          isActive: true,
        },
      });

      const expiredOfferRes = await fetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({
          items: [{ productId: availableProd.id, quantity: 1 }],
          offerId: expiredOffer.id,
        }),
      });
      assert(expiredOfferRes.status === 400, `Expected 400 for expired offer, got ${expiredOfferRes.status}`);
      console.log('  ✓ Checkout with expired offer rejected with 400 Bad Request');

      // 12.4 Valid Storewide Fixed-Amount Offer Applied Successfully
      const fixedOffer = await prisma.offer.create({
        data: {
          businessId,
          title: 'Festive ₹75 OFF',
          discountType: 'FIXED_AMOUNT',
          discountValue: 75,
          startDate: new Date(Date.now() - 3600000),
          endDate: new Date(Date.now() + 86400000 * 7),
          isActive: true,
        },
      });

      const fixedOrderRes = await fetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({
          items: [{ productId: availableProd.id, quantity: 1 }],
          offerId: fixedOffer.id,
          paymentMethod: 'CASH',
        }),
      });
      assert(fixedOrderRes.status === 201, `Expected 201 for valid fixed offer order, got ${fixedOrderRes.status}`);
      const fixedOrderData = (await fixedOrderRes.json()) as any;
      const fixedOrder = fixedOrderData.data;

      assert(fixedOrder.discountAmount === 75, `Expected discountAmount 75, got ${fixedOrder.discountAmount}`);
      assert(
        fixedOrder.notes && fixedOrder.notes.includes('Festive ₹75 OFF'),
        `Order notes must reference applied offer title: "${fixedOrder.notes}"`
      );
      const expectedTaxable = Math.max(0, availableProd.sellingPrice - 75);
      const businessRec = await prisma.business.findUnique({ where: { id: businessId } });
      const taxRate = businessRec?.taxRate || 5.0;
      const expectedTotal = Math.round((expectedTaxable + (expectedTaxable * taxRate) / 100) * 100) / 100;
      assert(
        Math.abs(fixedOrder.totalAmount - expectedTotal) < 0.02,
        `Expected totalAmount ${expectedTotal}, got ${fixedOrder.totalAmount}`
      );
      console.log(`  ✓ POS checkout applied Fixed-Amount offer (₹75 OFF): Discount recorded as ₹${fixedOrder.discountAmount}`);

      // 12.5 Valid Percentage Offer with Category Restriction Applied Strictly to Eligible Items
      const otherCategoryProd = await prisma.product.create({
        data: {
          businessId,
          name: 'Special Masala Chai Box',
          categoryName: 'Beverages & Tea',
          sellingPrice: 200,
          purchasePrice: 140,
          quantity: 20,
        },
      });

      const percentOffer = await prisma.offer.create({
        data: {
          businessId,
          title: 'Tea & Beverage 15% Savings',
          discountType: 'PERCENTAGE',
          discountValue: 15,
          startDate: new Date(Date.now() - 3600000),
          endDate: new Date(Date.now() + 86400000 * 7),
          eligibleCategories: JSON.stringify(['Beverages & Tea']),
          isActive: true,
        },
      });

      // Cart contains: 1 availableProd (Staples) + 1 otherCategoryProd (Beverages @ ₹200)
      // Only the Beverages item should get 15% discount = 15% of 200 = 30
      const multiCatOrderRes = await fetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({
          items: [
            { productId: availableProd.id, quantity: 1 },
            { productId: otherCategoryProd.id, quantity: 1 },
          ],
          offerId: percentOffer.id,
          paymentMethod: 'UPI',
        }),
      });
      assert(multiCatOrderRes.status === 201, `Expected 201 for category-scoped offer order, got ${multiCatOrderRes.status}`);
      const multiCatOrderData = (await multiCatOrderRes.json()) as any;
      const multiCatOrder = multiCatOrderData.data;

      const expectedDiscount = Math.round((200 * 0.15) * 100) / 100; // ₹30
      assert(
        multiCatOrder.discountAmount === expectedDiscount,
        `Expected category-restricted discount of ₹${expectedDiscount}, but got ₹${multiCatOrder.discountAmount}`
      );
      console.log(`  ✓ Category-scoped percentage offer strictly applied only to eligible category items (-₹${multiCatOrder.discountAmount})`);

      // 12.6 Multi-Tenant Isolation: Cannot apply another store's offer
      const secondBusiness = await prisma.business.create({
        data: {
          ownerId: owner!.id,
          name: 'Malleshwaram Store B',
          email: `storeB_offers_${Date.now()}@kirana.in`,
          phone: '+91 80 4455 6677',
          location: 'Malleshwaram, Bengaluru',
        },
      });

      const storeBOffer = await prisma.offer.create({
        data: {
          businessId: secondBusiness.id,
          title: 'Store B Exclusive ₹100 OFF',
          discountType: 'FIXED_AMOUNT',
          discountValue: 100,
          startDate: new Date(Date.now() - 3600000),
          endDate: new Date(Date.now() + 86400000),
          isActive: true,
        },
      });

      // Staff of Store A attempts to apply Store B's offer
      const crossTenantOfferRes = await fetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({
          items: [{ productId: availableProd.id, quantity: 1 }],
          offerId: storeBOffer.id,
        }),
      });
      assert(
        crossTenantOfferRes.status === 404,
        `Expected 404 when applying foreign store's offer, got ${crossTenantOfferRes.status}`
      );
      console.log('  ✓ Multi-tenant security verified: Applying foreign store’s offer rejected with 404 Not Found');

      // Clean up test offers, products, orders, and secondary business
      await prisma.order.delete({ where: { id: fixedOrder.id } });
      await prisma.order.delete({ where: { id: multiCatOrder.id } });
      await prisma.inventoryTransaction.deleteMany({ where: { productId: otherCategoryProd.id } });
      await prisma.product.delete({ where: { id: otherCategoryProd.id } });
      await prisma.offer.deleteMany({
        where: { id: { in: [inactiveOffer.id, expiredOffer.id, fixedOffer.id, percentOffer.id, storeBOffer.id] } },
      });
      await prisma.business.delete({ where: { id: secondBusiness.id } });
      console.log('  ✓ Cleaned up test offers, orders, and secondary store');
    }

    // =========================================================================
    // TEST SUITE 13: Categories & Customers CRUD (PUT/DELETE) & POS Tax Sync
    // =========================================================================
    console.log('\n🗂️ [TEST SUITE 13] Verifying Categories & Customers edit/delete endpoints and POS tax sync...');
    {
      const businessId = owner!.businessId!;

      // 13.1 Category PUT / DELETE
      const catCreateRes = await fetch(`${baseUrl}/api/categories`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ name: 'Test Snacks Temp', description: 'Temp desc', icon: '🍪' }),
      });
      assert(catCreateRes.status === 201, `Expected 201 creating temp category, got ${catCreateRes.status}`);
      const createdCat = ((await catCreateRes.json()) as any).data;

      const catProd = await prisma.product.create({
        data: {
          businessId,
          name: 'Temp Masala Sev',
          categoryName: createdCat.name,
          sellingPrice: 55,
          purchasePrice: 35,
          quantity: 10,
        },
      });

      // CUSTOMER blocked from PUT / DELETE categories
      const custCatPut = await fetch(`${baseUrl}/api/categories/${createdCat.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${customerToken}` },
        body: JSON.stringify({ name: 'Hacked Cat' }),
      });
      assert(custCatPut.status === 403, `Expected 403 for customer PUT category, got ${custCatPut.status}`);

      // Rename category and verify product categoryName propagates
      const renamedCatName = 'Test Namkeen Renamed';
      const catPutRes = await fetch(`${baseUrl}/api/categories/${createdCat.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ name: renamedCatName, description: 'Updated desc' }),
      });
      assert(catPutRes.status === 200, `Expected 200 updating category, got ${catPutRes.status}`);
      const updatedCatProd = await prisma.product.findUnique({ where: { id: catProd.id } });
      assert(
        updatedCatProd?.categoryName === renamedCatName,
        `Expected product categoryName to update to "${renamedCatName}", got "${updatedCatProd?.categoryName}"`
      );

      // Duplicate category name rejected (400)
      const dupCatRes = await fetch(`${baseUrl}/api/categories/${createdCat.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ name: 'Staples & Grains' }),
      });
      assert(dupCatRes.status === 400, `Expected 400 for duplicate category rename, got ${dupCatRes.status}`);

      // Deleting category while active products use it is blocked (400)
      const blockedCatDelRes = await fetch(`${baseUrl}/api/categories/${createdCat.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${staffToken}` },
      });
      assert(blockedCatDelRes.status === 400, `Expected 400 deleting category in use, got ${blockedCatDelRes.status}`);

      // Delete product, then delete category succeeds (200)
      await prisma.product.delete({ where: { id: catProd.id } });
      const catDelRes = await fetch(`${baseUrl}/api/categories/${createdCat.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${staffToken}` },
      });
      assert(catDelRes.status === 200, `Expected 200 deleting unused category, got ${catDelRes.status}`);
      console.log('  ✓ Category PUT (with product rename propagation & duplicate guard) and DELETE (with in-use guard) verified');

      // 13.2 Customer PUT / DELETE (preserving orders)
      const custCreateRes = await fetch(`${baseUrl}/api/customers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ name: 'Temp Customer A', phone: '+91 90000 11111', address: 'Old Address' }),
      });
      assert(custCreateRes.status === 201, `Expected 201 creating temp customer, got ${custCreateRes.status}`);
      const tempCust = ((await custCreateRes.json()) as any).data;

      // CUSTOMER blocked from PUT / DELETE customers
      const custPutBlocked = await fetch(`${baseUrl}/api/customers/${tempCust.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${customerToken}` },
        body: JSON.stringify({ name: 'Hijacked' }),
      });
      assert(custPutBlocked.status === 403, `Expected 403 for customer PUT customer, got ${custPutBlocked.status}`);

      // Update customer profile
      const custPutRes = await fetch(`${baseUrl}/api/customers/${tempCust.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ name: 'Temp Customer Updated', phone: '+91 90000 22222', address: 'New Address' }),
      });
      assert(custPutRes.status === 200, `Expected 200 updating customer, got ${custPutRes.status}`);
      const updatedCustData = ((await custPutRes.json()) as any).data;
      assert(updatedCustData.address === 'New Address', 'Customer address should update');

      // Create an order linked to this customer + verify tax calculation with fractional discount
      const taxProd = await prisma.product.findFirst({
        where: { businessId, isArchived: false, quantity: { gt: 5 } },
      });
      assert(taxProd, 'Product required for tax sync test');

      const fractionalDiscount = 12.35;
      const taxOrderRes = await fetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({
          customerId: tempCust.id,
          items: [{ productId: taxProd.id, quantity: 1 }],
          discountAmount: fractionalDiscount,
          paymentMethod: 'CASH',
        }),
      });
      assert(taxOrderRes.status === 201, `Expected 201 creating tax sync order, got ${taxOrderRes.status}`);
      const taxOrder = ((await taxOrderRes.json()) as any).data;
      const biz = await prisma.business.findUnique({ where: { id: businessId } });
      const rate = biz?.taxRate ?? 5.0;
      const expectedSubtotal = Math.round(taxProd.sellingPrice * 100) / 100;
      const expectedTaxable = Math.max(0, Math.round((expectedSubtotal - fractionalDiscount) * 100) / 100);
      const expectedTax = (expectedTaxable * rate) / 100;
      const expectedTotal = Math.round((expectedTaxable + expectedTax) * 100) / 100;
      assert(
        Math.abs(taxOrder.taxAmount - expectedTax) < 0.0001 && taxOrder.totalAmount === expectedTotal,
        `Tax sync mismatch: expected tax=${expectedTax}, total=${expectedTotal}; got tax=${taxOrder.taxAmount}, total=${taxOrder.totalAmount}`
      );
      console.log(`  ✓ POS tax calculation synchronized (taxRate=${rate}%, tax=₹${taxOrder.taxAmount.toFixed(2)}, total=₹${taxOrder.totalAmount.toFixed(2)})`);

      // Delete customer and verify order still exists with customerId === null
      const custDelRes = await fetch(`${baseUrl}/api/customers/${tempCust.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${staffToken}` },
      });
      assert(custDelRes.status === 200, `Expected 200 deleting customer, got ${custDelRes.status}`);
      const preservedOrder = await prisma.order.findUnique({ where: { id: taxOrder.id } });
      assert(preservedOrder && preservedOrder.customerId === null, 'Order must be preserved with customerId=null after customer deletion');

      await prisma.order.delete({ where: { id: taxOrder.id } });
      console.log('  ✓ Customer PUT and DELETE (preserving historical orders) verified');
    }

    // =========================================================================
    // TEST SUITE 14: Reports Sales, Recommendations, Offers CRUD, RBAC & Registration
    // =========================================================================
    console.log('\n🔍 [TEST SUITE 14] Verifying full API coverage (Reports, Notifications, Offers CRUD, Business & Owner Registration)...');
    {
      const businessId = owner!.businessId!;

      // 14.1 Sales Reports endpoint matches ReportsPage data contract
      const salesRes = await fetch(`${baseUrl}/api/reports/sales?timeframe=monthly`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert(salesRes.status === 200, `Expected 200 from GET /api/reports/sales, got ${salesRes.status}`);
      const salesData = ((await salesRes.json()) as any).data;
      assert(salesData.summary && typeof salesData.summary.totalRevenue === 'number', 'Reports must include summary.totalRevenue');
      assert(Array.isArray(salesData.bestSellingProducts), 'Reports must include bestSellingProducts array');
      assert(Array.isArray(salesData.salesByCategory), 'Reports must include salesByCategory array');
      assert(Array.isArray(salesData.transactions), 'Reports must include transactions array');
      console.log(`  ✓ GET /api/reports/sales returns complete summary, bestSellingProducts, salesByCategory, and ${salesData.transactions.length} transactions`);

      // 14.2 Notifications & Recommendations contract + read-all
      const recRes = await fetch(`${baseUrl}/api/notifications/recommendations`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert(recRes.status === 200, `Expected 200 from GET /api/notifications/recommendations, got ${recRes.status}`);
      const recData = ((await recRes.json()) as any).data;
      assert(Array.isArray(recData), 'Recommendations must be an array');
      if (recData.length > 0) {
        assert(typeof recData[0].productName === 'string', 'Recommendation must include productName');
        assert(typeof recData[0].suggestedReorder === 'number', 'Recommendation must include suggestedReorder');
      }
      const readAllRes = await fetch(`${baseUrl}/api/notifications/read-all`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert(readAllRes.status === 200, `Expected 200 from PUT /api/notifications/read-all, got ${readAllRes.status}`);
      console.log('  ✓ Notifications recommendations & PUT /api/notifications/read-all verified');

      // 14.3 Offers CRUD (POST validation, PUT update/toggle, DELETE, RBAC)
      const invalidPctOffer = await fetch(`${baseUrl}/api/offers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
          title: 'Invalid 150% Offer',
          discountType: 'PERCENTAGE',
          discountValue: 150,
          endDate: new Date(Date.now() + 86400000).toISOString(),
        }),
      });
      assert(invalidPctOffer.status === 400, `Expected 400 for >100% offer, got ${invalidPctOffer.status}`);

      const newOfferRes = await fetch(`${baseUrl}/api/offers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
          title: 'CRUD Test Offer',
          discountType: 'PERCENTAGE',
          discountValue: 12,
          startDate: new Date().toISOString(),
          endDate: new Date(Date.now() + 86400000 * 5).toISOString(),
          eligibleCategories: ['Staples & Grains'],
        }),
      });
      assert(newOfferRes.status === 201, `Expected 201 creating offer, got ${newOfferRes.status}`);
      const createdOffer = ((await newOfferRes.json()) as any).data;

      // STAFF blocked from PUT/DELETE offer
      const staffOfferPut = await fetch(`${baseUrl}/api/offers/${createdOffer.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${staffToken}` },
        body: JSON.stringify({ isActive: false }),
      });
      assert(staffOfferPut.status === 403, `Expected 403 for staff PUT /api/offers/:id, got ${staffOfferPut.status}`);

      // OWNER updates and pauses offer
      const ownerOfferPut = await fetch(`${baseUrl}/api/offers/${createdOffer.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ title: 'CRUD Test Offer Updated', isActive: false }),
      });
      assert(ownerOfferPut.status === 200, `Expected 200 for owner PUT /api/offers/:id, got ${ownerOfferPut.status}`);
      const updatedOffer = ((await ownerOfferPut.json()) as any).data;
      assert(updatedOffer.title === 'CRUD Test Offer Updated' && updatedOffer.isActive === false, 'Offer update did not persist');

      // OWNER deletes offer
      const ownerOfferDel = await fetch(`${baseUrl}/api/offers/${createdOffer.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert(ownerOfferDel.status === 200, `Expected 200 for owner DELETE /api/offers/:id, got ${ownerOfferDel.status}`);
      console.log('  ✓ Offers PUT /api/offers/:id & DELETE /api/offers/:id + RBAC & bounds verified');

      // 14.4 Inventory stock-in & transactions blocked for CUSTOMER; Business bounds validated
      const custStockIn = await fetch(`${baseUrl}/api/inventory/stock-in`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${customerToken}` },
        body: JSON.stringify({ productId: 'any', quantity: 10 }),
      });
      assert(custStockIn.status === 403, `Expected 403 for customer POST /api/inventory/stock-in, got ${custStockIn.status}`);

      const custInvTx = await fetch(`${baseUrl}/api/inventory/transactions`, {
        headers: { Authorization: `Bearer ${customerToken}` },
      });
      assert(custInvTx.status === 403, `Expected 403 for customer GET /api/inventory/transactions, got ${custInvTx.status}`);

      const badTaxBiz = await fetch(`${baseUrl}/api/business`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ taxRate: -5 }),
      });
      assert(badTaxBiz.status === 400, `Expected 400 for negative business taxRate, got ${badTaxBiz.status}`);
      console.log('  ✓ Inventory RBAC (CUSTOMER 403) & Business numeric bounds verified');

      // 14.5 Customer manual discount tampering blocked on POST /api/orders
      const custOrderProd = await prisma.product.findFirst({
        where: { businessId, isArchived: false, quantity: { gt: 5 } },
      });
      assert(custOrderProd, 'Product required for customer discount guard test');
      const custTamperOrder = await fetch(`${baseUrl}/api/orders`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${customerToken}` },
        body: JSON.stringify({
          items: [{ productId: custOrderProd.id, quantity: 1 }],
          discountAmount: 9999,
          paymentMethod: 'UPI',
        }),
      });
      assert(custTamperOrder.status === 201, `Expected 201 for customer order, got ${custTamperOrder.status}`);
      const custOrderBody = ((await custTamperOrder.json()) as any).data;
      assert(custOrderBody.discountAmount === 0, `SECURITY: Customer manual discount must be 0, got ${custOrderBody.discountAmount}`);
      assert(custOrderBody.items[0].costPrice === undefined, 'Customer order response must strip costPrice');
      await prisma.order.delete({ where: { id: custOrderBody.id } });
      console.log('  ✓ Customer manual discount tampering blocked (discountAmount forced to 0) & costPrice stripped');

      // 14.6 Local dev Owner Registration succeeds without SMTP using valid PNG document
      const validPngBytes = new Uint8Array([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
        0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
        0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
        0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
        0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
        0x42, 0x60, 0x82,
      ]);
      const testOwnerEmail = `owner_test_${Date.now()}@kirana.in`;
      const regForm = new FormData();
      regForm.append('ownerName', 'Test Store Owner');
      regForm.append('businessName', 'Test Kirana Mart');
      regForm.append('email', testOwnerEmail);
      regForm.append('phone', '+91 98450 77777');
      regForm.append('location', 'Indiranagar, Bengaluru');
      regForm.append('password', 'OwnerPass@123');
      regForm.append('verificationDocument', new Blob([validPngBytes], { type: 'image/png' }), 'license.png');

      const ownerRegRes = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        body: regForm,
      });
      assert(ownerRegRes.status === 200, `Expected 200 for local dev owner registration, got ${ownerRegRes.status}`);
      const ownerRegData = ((await ownerRegRes.json()) as any).data;
      assert(ownerRegData.user?.role === 'OWNER' && ownerRegData.business?.id, 'Owner registration must create user and business');
      await prisma.user.update({ where: { id: ownerRegData.user.id }, data: { businessId: null } });
      await prisma.business.delete({ where: { id: ownerRegData.business.id } });
      await prisma.user.delete({ where: { id: ownerRegData.user.id } });
      console.log('  ✓ Owner registration (with verification document & non-prod SMTP fallback) verified');
    }

    // =========================================================================
    // TEST SUITE 15: Priority 1/2/6 hardening (JWT secret, Zod, Decimal, barcode & alerts)
    // =========================================================================
    console.log('\n🧪 [TEST SUITE 15] Verifying JWT secret enforcement, Zod validation, Decimal responses, barcode lookup & stock alerts...');
    {
      const businessId = owner!.businessId!;

      // 15.1 Mandatory JWT secret: no hardcoded fallback, fail fast without env var
      const originalSecret = process.env.JWT_SECRET;
      try {
        delete process.env.JWT_SECRET;
        let secretThrew = false;
        try {
          getJwtSecret();
        } catch {
          secretThrew = true;
        }
        assert(secretThrew, 'getJwtSecret() must throw when JWT_SECRET is absent');

        let appThrew = false;
        try {
          createApp();
        } catch {
          appThrew = true;
        }
        assert(appThrew, 'createApp() must fail fast when JWT_SECRET is absent');
      } finally {
        process.env.JWT_SECRET = originalSecret;
      }
      const authSource = require('fs').readFileSync(require('path').resolve(__dirname, 'routes/auth.routes.ts'), 'utf8') as string;
      assert(!authSource.includes('kirana-ultra-secure'), 'Hardcoded JWT fallback must be removed from auth routes');
      console.log('  ✓ Mandatory JWT_SECRET enforced (no fallback; bootstrap fails without it)');

      // 15.2 Zod request validation returns standardized 400 + issues array
      const zodInvalid = await fetch(`${baseUrl}/api/products`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({ name: '', sellingPrice: 'not-a-number', quantity: -3 }),
      });
      assert(zodInvalid.status === 400, `Expected 400 from Zod validation, got ${zodInvalid.status}`);
      const zodInvalidBody = (await zodInvalid.json()) as any;
      assert(zodInvalidBody.success === false && Array.isArray(zodInvalidBody.errors) && zodInvalidBody.errors.length > 0,
        'Zod errors must include success:false and an issues array');
      console.log('  ✓ Zod validation middleware rejects malformed product payload with structured errors');

      // 15.3 Decimal currency columns are returned as JS numbers, not Decimal objects/strings
      const barcode = `QA-${Date.now()}`;
      const createRes = await fetch(`${baseUrl}/api/products`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken}` },
        body: JSON.stringify({
          name: 'QA Barcode & Stock Alert Item',
          barcode,
          sellingPrice: 123.45,
          purchasePrice: 80.1,
          quantity: 1,
          reorderLevel: 10,
        }),
      });
      assert(createRes.status === 201, `Expected 201 creating QA product, got ${createRes.status}`);
      const qaProduct = ((await createRes.json()) as any).data;
      assert(typeof qaProduct.sellingPrice === 'number' && typeof qaProduct.purchasePrice === 'number',
        'Decimal product prices must serialize as numbers');

      const barcodeRes = await fetch(`${baseUrl}/api/products/barcode/${barcode}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert(barcodeRes.status === 200, `Expected 200 from barcode lookup, got ${barcodeRes.status}`);
      const barcodeData = ((await barcodeRes.json()) as any).data;
      assert(barcodeData.id === qaProduct.id, 'Barcode lookup must return the matching product');

      const searchRes = await fetch(`${baseUrl}/api/products?search=${encodeURIComponent(barcode)}`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert(searchRes.status === 200, `Expected 200 from product search, got ${searchRes.status}`);
      const searchData = ((await searchRes.json()) as any).data;
      assert(searchData.some((p: any) => p.id === qaProduct.id), 'Product search by barcode must find the QA item');
      console.log('  ✓ Barcode lookup & URL deep-link product search verified; Decimal fields returned as numbers');

      // 15.4 Stock alert recommendations include the low-stock QA item with numeric costs
      const otherLowStock = await prisma.product.findMany({
        where: { businessId, isArchived: false, stockStatus: { in: ['LOW_STOCK', 'OUT_OF_STOCK'] }, id: { not: qaProduct.id } },
        select: { id: true },
      });
      const otherIds = otherLowStock.map((p) => p.id);
      try {
        if (otherIds.length > 0) {
          await prisma.product.updateMany({ where: { id: { in: otherIds } }, data: { isArchived: true } });
        }
        const recRes = await fetch(`${baseUrl}/api/notifications/recommendations`, {
          headers: { Authorization: `Bearer ${ownerToken}` },
        });
        assert(recRes.status === 200, `Expected 200 from recommendations, got ${recRes.status}`);
        const recs = ((await recRes.json()) as any).data;
        const qaRec = recs.find((r: any) => r.productId === qaProduct.id);
        assert(qaRec, 'Low-stock QA product must generate a restock recommendation');
        assert(qaRec.urgency === 'MEDIUM' && typeof qaRec.estimatedCost === 'number' && qaRec.estimatedCost > 0,
          'Stock alert must include urgency and numeric estimatedCost');
        console.log('  ✓ Low-stock alert recommendation verified (urgency, reorder quantity & Decimal-based cost)');
      } finally {
        if (otherIds.length > 0) {
          await prisma.product.updateMany({ where: { id: { in: otherIds } }, data: { isArchived: false } });
        }
        await prisma.product.delete({ where: { id: qaProduct.id } });
      }

      // 15.5 Reports totals remain numeric after Decimal migration
      const numericSalesRes = await fetch(`${baseUrl}/api/reports/sales?timeframe=monthly`, {
        headers: { Authorization: `Bearer ${ownerToken}` },
      });
      assert(numericSalesRes.status === 200, `Expected 200 from sales report, got ${numericSalesRes.status}`);
      const numericSales = ((await numericSalesRes.json()) as any).data;
      assert(typeof numericSales.summary.totalRevenue === 'number' && typeof numericSales.totalProfit === 'number',
        'Sales report totals must be numeric after Decimal migration');
      console.log('  ✓ Sales report totals are numeric after Decimal migration');
    }

    console.log('\n🎉 ALL SECURITY & RBAC VERIFICATION ASSERTIONS PASSED SUCCESSFULLY!');
  } catch (err) {
    console.error('❌ Verification test failed:', err);
    process.exitCode = 1;
  } finally {
    if (server) {
      await new Promise<void>((resolve) => (server as http.Server).close(() => resolve()));
    }
    await prisma.$disconnect();
    process.exit(process.exitCode || 0);
  }
}

runTests();
