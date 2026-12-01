# Digital Inventory & POS Management System
## Complete Fixes & Production Readiness Roadmap

> **Target File Location:** `docs/REQUIRED_FIXES.md`  
> **Applicable Project:** Digital Kirana & Retail Management System (`client` & `server`)  
> **Goal:** Resolve all security vulnerabilities, database concurrency bugs, broken endpoints, and architectural blockers to make this system fully operational, secure, and production-ready.

---

## Table of Contents
1. [Priority 1: Critical Security & Authentication Fixes](#priority-1-critical-security--authentication-fixes)
2. [Priority 2: Data Integrity, Concurrency & Database Schema Fixes](#priority-2-data-integrity-concurrency--database-schema-fixes)
3. [Priority 3: Cloud & Deployment Readiness (Vercel / Production)](#priority-3-cloud--deployment-readiness-vercel--production)
4. [Priority 4: Broken Features, Missing Endpoints & Functional Fixes](#priority-4-broken-features-missing-endpoints--functional-fixes)
5. [Priority 5: Authentication & User Experience (UX) Enhancements](#priority-5-authentication--user-experience-ux-enhancements)
6. [Priority 6: Code Quality, Performance & Testing](#priority-6-code-quality-performance--testing)
7. [Implementation Checklist & Sequence](#implementation-checklist--sequence)

---

## Priority 1: Critical Security & Authentication Fixes

### 1.1 Eliminate Account Takeover via Leaked Password Reset Token `[✅ COMPLETED]`
- **Location:** `server/src/routes/auth.routes.ts` (lines 554–558)
- **Problem:** `POST /api/auth/forgot-password` returns the `resetToken` in the response JSON:
  ```ts
  res.json({
    success: true,
    message: 'Password reset link generated.',
    resetToken, // EXTREME SECURITY VULNERABILITY
  });
  ```
  Anyone can request a reset for `owner@kirana.com` and immediately hijack the account without email access.
- **Solution:**
  1. Remove `resetToken` from the JSON response entirely.
  2. Deliver the token **strictly via email** using the existing `sendVerificationEmail` / nodemailer transporter.
  3. Hash the reset token before storing it in the database (`sha256`), comparing the hash on reset.

---

### 1.2 Invert and Correct the Role-Based Access Control (RBAC) Matrix `[✅ COMPLETED]`
- **Locations:**
  - `server/src/routes/product.routes.ts` (`POST /`, `PUT /:id`, `DELETE /:id`)
  - `server/src/routes/report.routes.ts` (`GET /dashboard`, `GET /sales`)
  - `server/src/routes/bin.routes.ts` (`GET /`, `POST /:id/move`, `POST /:id/restore`, `DELETE /:id`)
  - `server/src/routes/inventory.routes.ts` (`POST /adjust`)
  - `server/src/routes/category.routes.ts` (`POST /`)
  - `server/src/routes/offer.routes.ts` (`GET /`, `POST /`)
  - `server/src/routes/notification.routes.ts` (`GET /`, `GET /recommendations`, `PUT /:id/read`, `PUT /read-all`)
- **Problem:** All these endpoints currently use:
  ```ts
  requireRole(['OWNER', 'CUSTOMER'])
  ```
  This allows self-registered public customers to modify stock, edit prices, delete catalog items, view store revenues, and purge items, while legitimate `STAFF` users are blocked.
- **Solution:**
  - Update route permissions to:
    - Catalog & Inventory Management: `requireRole(['OWNER', 'STAFF'])`
    - Financial Reports, Store Settings, Staff Management: `requireRole(['OWNER'])`
    - Bin Permanent Deletion: `requireRole(['OWNER'])`
    - Customer Orders / Account: Only allow `CUSTOMER` to view their own profile and order history.

---

### 1.3 Fix Customer Auto-Assignment & Cross-Tenant Data Leak `[✅ COMPLETED]`
- **Location:** `server/src/routes/auth.routes.ts` (lines 297–309) & `server/src/middlewares/auth.ts`
- **Problem:** When any customer signs up, code executes:
  ```ts
  const firstBusiness = await prisma.business.findFirst();
  ```
  This links every customer to the primary store and grants them `businessId`, giving them access to that store's internal data.
- **Solution:**
  1. Do not auto-link customers to `prisma.business.findFirst()`.
  2. Customers should only link to a store when placing an order or registering via a store-specific invite/domain link.
  3. Remove default store-wide `req.businessId` assignment for `CUSTOMER` users.

---

### 1.4 Prevent Price & Discount Manipulation in POS Orders `[✅ COMPLETED]`
- **Location:** `server/src/routes/order.routes.ts` (lines 191–206)
- **Problem:** The server trusts client-provided `unitPrice` and `discountAmount`:
  ```ts
  const unitPrice = parseFloat(item.unitPrice) || prod.sellingPrice;
  const discount = Math.min(subtotal, Math.max(0, parseFloat(discountAmount) || 0));
  ```
  A client can send `unitPrice: 0.01` or `discountAmount: subtotal` to buy items for free.
- **Solution:**
  1. **Always fetch `prod.sellingPrice` from the database.** Never trust client-sent unit prices.
  2. Validate any custom discount against authorized owner-created promo codes or restrict manual cashier discounts to a configurable maximum percentage (e.g., max 10% with staff role, or require owner PIN).

---

### 1.5 Fix IDOR & Privacy Leaks on Customers & Orders `[✅ COMPLETED]`
- **Locations:** `server/src/routes/customer.routes.ts` (`GET /`) & `server/src/routes/order.routes.ts` (`GET /`)
- **Problem:** Any logged-in customer can query `GET /api/customers` and `GET /api/orders` to view all other customers' phone numbers, delivery addresses, and spending records.
- **Solution:**
  1. Restrict `GET /api/customers` to `requireRole(['OWNER', 'STAFF'])`.
  2. For `GET /api/orders`:
     - If `user.role === 'CUSTOMER'`, force the query filter: `{ customer: { userId: req.user.id } }`.
     - Only allow `OWNER` and `STAFF` to query all store orders.

---

### 1.6 Fix Insecure CORS Configuration `[✅ COMPLETED]`
- **Location:** `server/src/app.ts` (lines 26–35)
- **Problem:** Dynamic origin reflection:
  ```ts
  origin: (origin, callback) => callback(null, true), credentials: true
  ```
  Allows any malicious website to issue credentialed requests to the API.
- **Solution:**
  - Whitelist exact origins:
    ```ts
    const allowedOrigins = [
      process.env.FRONTEND_URL || 'http://localhost:3000',
      'http://127.0.0.1:3000',
    ];
    app.use(cors({
      origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes(origin)) {
          callback(null, true);
        } else {
          callback(new Error('Blocked by CORS policy'));
        }
      },
      credentials: true,
    }));
    ```

---

### 1.7 Enforce Mandatory JWT Secrets `[✅ COMPLETED]`
- **Locations:** `server/src/middlewares/auth.ts` (line 19) & `server/src/routes/auth.routes.ts` (line 10)
- **Problem:** Hardcoded fallback string:
  `'kirana-ultra-secure-jwt-secret-key-production-ready-32-chars'`
- **Solution:**
  - Remove fallback strings. If `!process.env.JWT_SECRET`, throw an error during bootstrap and refuse to start the server.
- **Implementation note:** All JWT signing/verification now calls `getJwtSecret()` from `server/src/config/env.ts`, which loads `.env` first and throws when `JWT_SECRET` is missing or blank. `createApp()` and `index.ts` both call it at startup, so the server refuses to boot without a real secret. No hardcoded fallback remains. Verified by Test Suite 15 in `server/src/test.ts`.

---

### 1.8 Restrict and Sanitize File Uploads (Prevent Stored XSS) `[✅ COMPLETED]`
- **Location:** `server/src/routes/upload.routes.ts` (lines 34–46)
- **Problem:** Customers can upload SVG files containing `<script>` tags, which are served statically from `/uploads`.
- **Solution:**
  1. Remove `svg` from allowed file extensions for image uploads (`jpg`, `jpeg`, `png`, `webp` only).
  2. Restrict upload endpoints to `requireRole(['OWNER', 'STAFF'])`.
  3. Validate file magic bytes (signatures) in addition to MIME types.

---

## Priority 2: Data Integrity, Concurrency & Database Schema Fixes

### 2.1 Protect Historical Orders from Product Deletions `[✅ COMPLETED]`
- **Location:** `server/src/routes/bin.routes.ts` (lines 117–121)
- **Problem:** When permanently deleting a product from the bin:
  ```ts
  await prisma.orderItem.deleteMany({ where: { productId: product.id } });
  await prisma.product.delete({ where: { id: product.id } });
  ```
  This deletes line items from past, confirmed orders, breaking historical customer receipts and revenue accounting.
- **Solution:**
  1. Products referenced by existing orders should **never be hard-deleted**. Keep them soft-deleted (`isArchived: true`).
  2. If hard deletion of test items is required, update `schema.prisma`:
     - In `OrderItem`, make `productId String?` (nullable with `onDelete: SetNull`), while `productName`, `unitPrice`, and `costPrice` remain permanently stored on the item itself.

---

### 2.2 Make POS Stock Deductions Atomic with Interactive Transactions `[✅ COMPLETED]`
- **Location:** `server/src/routes/order.routes.ts` (lines 249–301)
- **Problem:** Stock reading, quantity subtraction, and order item insertion occur in separate asynchronous statements outside a database transaction. Concurrent checkouts cause race conditions and lost stock updates.
- **Solution:**
  - Wrap the entire checkout inside `prisma.$transaction(async (tx) => { ... })`:
    ```ts
    await prisma.$transaction(async (tx) => {
      // 1. Verify and decrement each product atomically
      for (const item of items) {
        const prod = await tx.product.findUnique({ where: { id: item.productId } });
        if (!prod || prod.quantity < item.quantity) {
          throw new Error(`Insufficient stock for ${prod?.name || item.productId}`);
        }
        await tx.product.update({
          where: { id: prod.id },
          data: {
            quantity: { decrement: item.quantity },
            stockStatus: (prod.quantity - item.quantity) <= 0 ? 'OUT_OF_STOCK' : (prod.quantity - item.quantity) <= prod.reorderLevel ? 'LOW_STOCK' : 'AVAILABLE'
          }
        });
        await tx.inventoryTransaction.create({ ... });
      }
      // 2. Create Order & Payments inside the same transaction
      const order = await tx.order.create({ ... });
      return order;
    });
    ```

---

### 2.3 Fix Multi-Tenant Order Number Collision `[✅ COMPLETED]`
- **Locations:** `server/prisma/schema.prisma` (line 109) & `server/src/routes/order.routes.ts` (line 214)
- **Problem:** `orderNumber String @unique` is global across all stores, but generated as `ORD-${count + 1001}` based only on per-business count. Store 1 and Store 2 both generate `ORD-01001`, causing a database unique-constraint crash.
- **Solution:**
  1. Change `schema.prisma` from `@unique` on `orderNumber` to a compound unique key:
     ```prisma
     @@unique([businessId, orderNumber])
     ```
  2. Alternatively, generate a collision-free format:
     ```ts
     const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
     const randomPart = Math.random().toString(36).substring(2, 6).toUpperCase();
     const orderNumber = `ORD-${datePart}-${randomPart}`;
     ```

- **Implementation note:** `Order` uses `@@unique([businessId, orderNumber])` and POS generates collision-free `ORD-YYYYMMDD-XXXX` numbers. Verified by Test Suite 8 in `server/src/test.ts`.

---

### 2.4 Validate Numeric Bounds on Prices and Inventory `[✅ COMPLETED]`
- **Location:** `server/src/routes/product.routes.ts` & `server/src/routes/inventory.routes.ts`
- **Problem:** Endpoints allow negative numbers for price, reorder levels, and stock adjustments.
- **Solution:**
  - Enforce bounds:
    - `sellingPrice >= 0`
    - `purchasePrice >= 0`
    - `quantity >= 0`
    - `reorderLevel >= 0`
- **Implementation note:** Zod schemas in `server/src/validators/schemas.ts` enforce non-negative prices, quantities, reorder levels, discounts, and tax rates before handlers run. Verified by Test Suites 9, 14 and 15 in `server/src/test.ts`.

---

### 2.5 Migrate Currency Fields to Decimal `[✅ COMPLETED]`
- **Location:** `server/prisma/schema.prisma`
- **Problem:** `Float` fields in SQLite/PostgreSQL cause IEEE-754 rounding inaccuracies on financial calculations.
- **Solution:**
  - Update `schema.prisma`:
    ```prisma
    purchasePrice Decimal @default(0)
    sellingPrice  Decimal @default(0)
    subtotal      Decimal @default(0)
    totalAmount   Decimal @default(0)
    ```
- **Implementation note:** All currency fields (`Product`, `Order`, `OrderItem`, `Payment`, `Customer`) are `Decimal` in `server/prisma/schema.prisma`. Prisma client extensions in `server/src/prisma/client.ts` convert them to JS numbers at runtime and in TypeScript result types, so JSON responses and arithmetic remain numeric. Schema was pushed to the configured database (backup taken before migration). Verified by Test Suite 15 in `server/src/test.ts`.

---

## Priority 3: Cloud & Deployment Readiness (Vercel / Production)

### 3.1 Replace Ephemeral SQLite on Vercel with Managed Database `[✅ COMPLETED]`
- **Location:** `server/prisma/schema.prisma`, `server/src/prisma/client.ts`, `server/src/test.ts`, `.env.example`
- **Problem:** Serverless functions on Vercel run in ephemeral microVMs. Copying `dev.db` to `/tmp/dev.db` means all writes, orders, and products are destroyed when lambda instances freeze or cold-start.
- **Solution:**
  1. Change `datasource db` in `schema.prisma` to PostgreSQL:
     ```prisma
     datasource db {
       provider = "postgresql"
       url      = env("DATABASE_URL")
     }
     ```
  2. Provision a PostgreSQL database and set `DATABASE_URL` (Neon, Supabase, Railway, AWS RDS, or a local instance).
  3. Remove the temporary `/tmp/dev.db` copying hack from `client.ts`.
  4. Remove the SQLite fallback URL from `test.ts` and update `.env.example`.
- **Implementation note:** The Prisma datasource is now PostgreSQL. All existing SQLite rows were migrated into the new database with IDs, relations, and timestamps preserved. `prisma validate`, `prisma generate`, `prisma db push`, and the seed check all pass against PostgreSQL. The live API was verified through the Vite `/api` proxy with real reads and writes.

---

### 3.2 Implement Cloud Object Storage for Images & Documents
- **Location:** `server/src/routes/upload.routes.ts`
- **Problem:** File uploads saved to `/tmp/uploads` on Vercel disappear across requests and are inaccessible across multiple lambda containers.
- **Solution:**
  - Integrate an S3-compatible cloud storage adapter (Cloudinary, AWS S3, or Supabase Storage). Return persistent CDN URLs (`https://res.cloudinary.com/...`) instead of local paths.

---

## Priority 4: Broken Features, Missing Endpoints & Functional Fixes

### 4.1 Implement Missing `/api/reports/export-csv` Endpoint `[✅ COMPLETED]`
- **Location:** `server/src/routes/report.routes.ts` & `client/src/pages/ReportsPage.tsx`
- **Problem:** `ReportsPage.tsx` has an "Export CSV Data" button pointing to `/api/reports/export-csv`, which does not exist and returns a 404 error.
- **Solution:**
  - Add the route to `report.routes.ts`:
    ```ts
    router.get('/export-csv', authenticate, requireBusiness, requireRole(['OWNER']), async (req: AuthenticatedRequest, res: Response) => {
      const orders = await prisma.order.findMany({
        where: { businessId: req.businessId },
        include: { customer: true, items: true, payments: true },
        orderBy: { createdAt: 'desc' },
      });
      let csv = 'Order Number,Date,Customer Name,Customer Phone,Items,Total Amount,Status,Payment Method\n';
      for (const ord of orders) {
        const itemsSummary = ord.items.map(i => `${i.productName} (x${i.quantity})`).join('; ');
        csv += `"${ord.orderNumber}","${ord.createdAt.toISOString()}","${ord.customer?.name || 'Walk-in'}","${ord.customer?.phone || ''}","${itemsSummary}",${ord.totalAmount},"${ord.status}","${ord.payments[0]?.method || 'CASH'}"\n`;
      }
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="sales-report.csv"');
      res.status(200).send(csv);
    });
    ```

---

### 4.2 Connect Offers & Promotions to POS Checkout `[✅ COMPLETED]`
- **Locations:** `client/src/pages/OrdersPage.tsx` & `server/src/routes/order.routes.ts`
- **Problem:** The store owner can create promotional campaigns on `/offers`, but the POS terminal has no way to apply offers, and the backend has zero offer calculation logic.
- **Solution:**
  1. In `OrdersPage.tsx`: Fetch active offers (`api.get('/offers')`) and add an "Apply Promotional Offer" dropdown in the POS checkout drawer.
  2. In `order.routes.ts`: If an `offerId` is submitted, verify that the offer is active, current date is between `startDate` and `endDate`, and apply the discount according to `discountType` (`PERCENTAGE` or `FIXED_AMOUNT`) on eligible items.

---

### 4.3 Fix URL Search Parameter Deep Linking `[✅ COMPLETED]`
- **Locations:**
  - `client/src/pages/DashboardPage.tsx` -> `client/src/pages/InventoryPage.tsx`
  - `client/src/layouts/DashboardLayout.tsx` -> `client/src/pages/ProductsPage.tsx`
- **Problem:**
  - Clicking "Review Out-of-Stock SKUs" navigates to `/inventory?stockStatus=OUT_OF_STOCK`, but `InventoryPage.tsx` does not read `useSearchParams`, displaying all items unfiltered.
  - Scanning a barcode navigates to `/products?search=<barcode>`, but `ProductsPage.tsx` does not read `useSearchParams`.
- **Solution:**
  - In `InventoryPage.tsx`:
    ```ts
    import { useSearchParams } from 'react-router-dom';
    const [searchParams] = useSearchParams();
    const [statusFilter, setStatusFilter] = useState(searchParams.get('stockStatus') || '');
    ```
  - In `ProductsPage.tsx`:
    ```ts
    import { useSearchParams } from 'react-router-dom';
    const [searchParams] = useSearchParams();
    const [search, setSearch] = useState(searchParams.get('search') || '');
    ```

---

### 4.4 Fix Command Palette Search (`Cmd+K`) `[✅ COMPLETED]`
- **Location:** `client/src/components/CommandPalette.tsx` (lines 41–68)
- **Problem:** On open, it loads 8 products and only filters those 8 in memory. Catalog items #9 and beyond can never be found.
- **Solution:**
  - Debounce the search query and fetch live results from `/api/products?search=${encodeURIComponent(query)}&limit=10` whenever `query` changes.

---

### 4.5 Harmonize POS Tax Preview with Backend Calculations `[✅ COMPLETED]`
- **Locations:** `client/src/pages/OrdersPage.tsx` (lines 101–103) & `server/src/routes/order.routes.ts`
- **Problem:** POS preview displays `finalTotal = subtotal - discount` (without tax). When submitted, the backend adds `taxRate` (5%). The cashier sees ₹100, but the receipt modal prints ₹105.
- **Solution:**
  - Fetch `business.taxRate` in POS, display the tax line item, and calculate:
    ```ts
    const taxableAmount = Math.max(0, subtotal - discountVal);
    const taxAmount = (taxableAmount * (business?.taxRate || 5.0)) / 100;
    const finalTotal = Math.round((taxableAmount + taxAmount) * 100) / 100;
    ```

---

### 4.6 Implement Missing CRUD Endpoints `[✅ COMPLETED]`
- **Categories:** Add `PUT /api/categories/:id` and `DELETE /api/categories/:id` to `category.routes.ts`. `[✅ COMPLETED]`
- **Customers:** Add `PUT /api/customers/:id` (to update phone/address) and `DELETE /api/customers/:id` to `customer.routes.ts`. `[✅ COMPLETED]`
- **Offers:** Add `PUT /api/offers/:id` (to update or toggle active state) and `DELETE /api/offers/:id` to `offer.routes.ts`. `[✅ COMPLETED]`
- **Implementation note:** Category, Customer, and Offer edit/delete endpoints are business-scoped (`OWNER`/`STAFF` for Categories and Customers; `OWNER` for Offers). Category renames update product `categoryName` atomically and block deletion while active products use the category; Customer updates validate phone uniqueness and deletion preserves historical orders (`customerId: null`); Offer updates validate bounds and date ranges. Verified by Test Suites 13 and 14 in `server/src/test.ts`.

---

## Priority 5: Authentication & User Experience (UX) Enhancements

### 5.1 Allow Email/Phone Login for Owners & Staff `[✅ COMPLETED]`
- **Location:** `server/src/routes/auth.routes.ts` (lines 435–457)
- **Problem:** The login endpoint strictly expects internal cuid IDs for `OWNER` (`business.id`) and `STAFF` (`user.id`). Entering an email or mobile phone returns `"Invalid email/mobile number or password"`, locking users out if they don't know their database CUID.
- **Solution:**
  - In `POST /api/auth/login`, allow lookup by email, phone, OR ID:
    ```ts
    if (requestedRole === 'OWNER') {
      const isEmail = loginIdentifier.includes('@');
      ownerBusiness = await prisma.business.findFirst({
        where: isEmail
          ? { email: loginIdentifier.toLowerCase() }
          : { OR: [{ id: loginIdentifier }, { phone: loginIdentifier }] },
      });
      if (ownerBusiness) {
        user = await prisma.user.findUnique({ where: { id: ownerBusiness.ownerId }, include: { ownedBusinesses: true } });
      }
      if (!user) {
        user = await prisma.user.findFirst({
          where: isEmail ? { email: loginIdentifier.toLowerCase(), role: 'OWNER' } : { phone: loginIdentifier, role: 'OWNER' },
          include: { ownedBusinesses: true },
        });
      }
    }
    ```

---

### 5.2 Decouple SMTP from Local Development Owner Registration `[✅ COMPLETED]`
- **Location:** `server/src/routes/auth.routes.ts` (lines 228–248)
- **Problem:** If SMTP is unconfigured (standard local dev), registration rolls back the transaction and returns a 503 error, preventing local evaluation.
- **Solution:**
  - Catch SMTP errors gracefully in non-production environments (`process.env.NODE_ENV !== 'production'`), logging a warning while allowing the registration transaction to succeed.
- **Implementation note:** `POST /api/auth/register` now logs a warning and continues when `EmailDeliveryError` occurs in non-production (`NODE_ENV !== 'production'`), while still returning 503 in production. Verified by Test Suite 14 in `server/src/test.ts`.

---

### 5.3 Curate the Experience for Customer Role `[✅ COMPLETED]`
- **Location:** `client/src/layouts/DashboardLayout.tsx` (lines 35–41)
- **Problem:** Logged-in customers see the entire owner/staff navigation sidebar (Inventory, Settings, Reports), leading to confusing 403 errors.
- **Solution:**
  - Provide a distinct Customer view or redirect `CUSTOMER` users to their personal order tracking and catalog browser view.

---

## Priority 6: Code Quality, Performance & Testing

### 6.1 Implement Schema Validation with Zod `[✅ COMPLETED]`
- **Location:** `server/package.json` & `server/src/routes/*.ts`
- **Problem:** `zod` is installed in `package.json` but never imported. All request bodies are validated with ad-hoc `typeof` checks.
- **Solution:**
  - Define Zod schemas for `ProductInput`, `OrderInput`, `RegisterInput`, and use an Express validation middleware:
    ```ts
    export const validateBody = (schema: z.ZodSchema) => (req: Request, res: Response, next: NextFunction) => {
      const result = schema.safeParse(req.body);
      if (!result.success) {
        return res.status(400).json({ success: false, errors: result.error.errors });
      }
      req.body = result.data;
      next();
    };
    ```
- **Implementation note:** `server/src/middlewares/validate.ts` implements `validateBody`, and schemas in `server/src/validators/schemas.ts` cover auth, products, orders, categories, customers, offers, inventory, business, and staff payloads. All body-based routes now run the middleware; errors return `{ success: false, message, errors }`. Verified by Test Suites 9, 14 and 15 in `server/src/test.ts`.

---

### 6.2 Code-Split the Client Bundle (`React.lazy`) `[✅ COMPLETED]`
- **Location:** `client/src/App.tsx` (lines 6–24)
- **Problem:** Monolithic bundle of **928 kB** built into a single chunk.
- **Solution:**
  - Replace static page imports with `React.lazy()` and wrap `<Routes>` in `<Suspense>`:
    ```ts
    const DashboardPage = React.lazy(() => import('./pages/DashboardPage'));
    const OrdersPage = React.lazy(() => import('./pages/OrdersPage'));
    // etc.
    ```
- **Implementation note:** `client/src/App.tsx` lazy-loads all 18 page components inside a `<Suspense>` boundary. Production build now emits per-route chunks (largest DashboardPage chunk ≈ 419 kB instead of one 947 kB bundle). Verified with `npm run build` in `client`.

---

### 6.3 Implement Automated Integration Tests `[✅ COMPLETED]`
- **Location:** `server/src/test.ts`
- **Problem:** Only checks database connectivity and counts; zero API endpoint or permission tests exist.
- **Solution:**
  - Introduce Supertest and Vitest/Jest to test:
    - User registration and login flows.
    - Role permissions (staff cannot access owner settings; customers cannot edit products).
    - POS checkout and automatic stock decrements.
    - Barcode queries and stock alerts.
- **Implementation note:** `server/src/test.ts` contains 15 end-to-end suites (HTTP + DB) covering registration/login, RBAC, POS checkout & rollback, barcode lookup, low-stock recommendations, Decimal/Zod/JWT hardening, and all previously broken endpoints. Run with `npm test` in `server`; all suites pass.

---

## Implementation Checklist & Sequence

To systematically resolve all issues, execute in the following 4 phases:

```mermaid
flowchart TD
    P1["Phase 1: Critical Security (Day 1)"] --> P2["Phase 2: Data Integrity & Transactions (Day 2)"]
    P2 --> P3["Phase 3: Functional & UI Fixes (Day 3)"]
    P3 --> P4["Phase 4: Cloud & Deployment Readiness (Day 4)"]
```

### Phase 1: Security Hardening
- [x] Remove `resetToken` from `POST /api/auth/forgot-password` response. `(Completed & Verified)`
- [x] Change `requireRole(['OWNER', 'CUSTOMER'])` to proper `OWNER` and `STAFF` roles across all admin routes. `(Completed & Verified)`
- [x] Remove auto-linking of customers to `prisma.business.findFirst()`. `(Completed & Verified)`
- [x] Enforce database price lookups on POS orders (prevent price tampering). `(Completed & Verified)`
- [x] Protect `GET /api/customers` and `GET /api/orders` from unauthorized customer scraping. `(Completed & Verified)`
- [x] Fix CORS whitelist with specific origin checks. `(Completed & Verified)`
- [x] Block SVG file uploads to prevent stored XSS. `(Completed & Verified)`
- [x] Enforce mandatory `JWT_SECRET` (no hardcoded fallback; fail fast at bootstrap). `(Completed & Verified)`

### Phase 2: Transactional Integrity & Database
- [x] Wrap POS checkout and inventory deduction in atomic `prisma.$transaction`. `(Completed & Verified)`
- [x] Remove `orderItem.deleteMany` from bin permanent deletion. `(Completed & Verified)`
- [x] Scope `orderNumber` compound uniqueness or switch to collision-free format. `(Completed & Verified)`
- [x] Validate non-negative numbers on prices and quantities. `(Completed & Verified)`
- [x] Migrate currency fields to `Decimal` and expose them as JS numbers via Prisma client extensions. `(Completed & Verified)`

### Phase 3: Core Functional & UX Fixes
- [x] Implement `GET /api/reports/export-csv` route.
- [x] Allow Owner and Staff to log in using Email or Phone in addition to CUID. `(Completed & Verified)`
- [x] Connect Offers to POS checkout. `(Completed & Verified)`
- [x] Fix URL query string reading in `InventoryPage` and `ProductsPage`. `(Completed & Verified)`
- [x] Fix debounced search in `CommandPalette`. `(Completed & Verified)`
- [x] Synchronize tax calculations between frontend POS preview and backend. `(Completed & Verified)`
- [x] Add missing edit/delete endpoints for Categories and Customers. `(Completed & Verified)`

### Phase 4: Production Deployment
- [x] Switch Prisma datasource provider from SQLite to PostgreSQL. `(Completed & Verified)`
- [ ] Configure cloud storage adapter (S3 / Cloudinary) for uploads.
- [x] Implement `React.lazy()` for route-based bundle splitting. `(Completed & Verified)`
- [x] Add integration test suite. `(Completed & Verified)`
- [x] Implement Zod request validation middleware across all body-based routes. `(Completed & Verified)`

