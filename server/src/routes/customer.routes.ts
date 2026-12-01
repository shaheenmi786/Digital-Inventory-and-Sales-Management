import { Router, Response, NextFunction } from 'express';
import { prisma } from '../prisma/client';
import { authenticate, AuthenticatedRequest, requireBusiness, requireRole } from '../middlewares/auth';
import { validateBody } from '../middlewares/validate';
import { createCustomerSchema, updateCustomerSchema } from '../validators/schemas';

const router = Router();

// GET /api/customers
router.get('/', authenticate, requireBusiness, requireRole(['OWNER', 'STAFF']), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const { search, limit = 100 } = req.query;

    const where: any = {
      businessId: req.businessId,
    };

    if (search && typeof search === 'string' && search.trim() !== '') {
      const q = search.trim();
      where.OR = [
        { name: { contains: q } },
        { phone: { contains: q } },
        { email: { contains: q } },
        { address: { contains: q } },
      ];
    }

    const customers = await prisma.customer.findMany({
      where,
      orderBy: { totalSpending: 'desc' },
      take: parseInt(limit as string, 10) || 100,
    });

    res.json({ success: true, count: customers.length, data: customers });
  } catch (error) {
    next(error);
  }
});

// POST /api/customers
router.post('/', authenticate, requireBusiness, requireRole(['OWNER', 'STAFF']), validateBody(createCustomerSchema), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const { name, phone, email, address, notes } = req.body;

    if (!name || !phone) {
      res.status(400).json({ success: false, message: 'Customer name and phone number are required.' });
      return;
    }

    const existing = await prisma.customer.findFirst({
      where: { businessId: req.businessId, phone: phone.trim() },
    });

    if (existing) {
      res.status(400).json({ success: false, message: `Customer with phone ${phone} already exists.` });
      return;
    }

    const customer = await prisma.customer.create({
      data: {
        businessId: req.businessId!,
        name: name.trim(),
        phone: phone.trim(),
        email: email ? email.trim().toLowerCase() : undefined,
        address: address || undefined,
        notes: notes || undefined,
      },
    });

    res.status(201).json({ success: true, data: customer, message: `Customer ${customer.name} added.` });
  } catch (error) {
    next(error);
  }
});

// GET /api/customers/me - Authenticated customer viewing their own profile and order history
router.get('/me', authenticate, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const userPhone = req.user?.phone?.trim();
    const userEmail = req.user?.email?.trim();

    let customer = await prisma.customer.findFirst({
      where: {
        OR: [
          { userId: req.user!.id },
          ...(userPhone ? [{ phone: userPhone }] : []),
          ...(userEmail ? [{ email: userEmail }] : []),
        ],
      },
      include: {
        orders: {
          orderBy: { createdAt: 'desc' },
          take: 20,
          include: {
            items: true,
            payments: true,
          },
        },
      },
    });

    if (!customer) {
      res.status(404).json({ success: false, message: 'Customer profile not found.' });
      return;
    }

    // Auto-connect customer record to userId if not yet connected
    if (!customer.userId) {
      customer = await prisma.customer.update({
        where: { id: customer.id },
        data: { userId: req.user!.id },
        include: {
          orders: {
            orderBy: { createdAt: 'desc' },
            take: 20,
            include: {
              items: true,
              payments: true,
            },
          },
        },
      });
    }

    // Compute frequent products from previous orders
    const productFrequencyMap: Record<string, { productId: string; name: string; count: number; totalQty: number }> = {};
    const orders = (customer as any).orders || [];
    for (const order of orders) {
      for (const item of order.items || []) {
        if (!productFrequencyMap[item.productId]) {
          productFrequencyMap[item.productId] = {
            productId: item.productId,
            name: item.productName,
            count: 0,
            totalQty: 0,
          };
        }
        productFrequencyMap[item.productId].count += 1;
        productFrequencyMap[item.productId].totalQty += item.quantity;
      }
    }

    const frequentProducts = Object.values(productFrequencyMap).sort((a, b) => b.count - a.count);

    res.json({
      success: true,
      data: {
        ...customer,
        frequentProducts,
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/customers/:id
router.get('/:id', authenticate, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const isCustomer = req.user?.role === 'CUSTOMER';

    if (!isCustomer && !req.businessId) {
      res.status(403).json({ success: false, message: 'No registered Kirana business associated with this account.' });
      return;
    }

    const where: any = { id };
    if (req.businessId) {
      where.businessId = req.businessId;
    }

    let customer = await prisma.customer.findFirst({
      where,
      include: {
        orders: {
          orderBy: { createdAt: 'desc' },
          take: 20,
          include: {
            items: true,
            payments: true,
          },
        },
      },
    });

    if (!customer) {
      res.status(404).json({ success: false, message: 'Customer not found.' });
      return;
    }

    // Role check: CUSTOMER can only view their own profile (IDOR protection)
    if (isCustomer) {
      const userPhone = req.user?.phone?.trim();
      const userEmail = req.user?.email?.trim();
      const isOwner =
        customer.userId === req.user!.id ||
        (userPhone && customer.phone === userPhone) ||
        (userEmail && customer.email === userEmail);

      if (!isOwner) {
        res.status(403).json({ success: false, message: 'Access denied: you can only view your own customer profile.' });
        return;
      }

      // Auto-connect userId if not set
      if (!customer.userId) {
        customer = await prisma.customer.update({
          where: { id: customer.id },
          data: { userId: req.user!.id },
          include: {
            orders: {
              orderBy: { createdAt: 'desc' },
              take: 20,
              include: {
                items: true,
                payments: true,
              },
            },
          },
        });
      }
    }

    // Compute frequent products from previous orders
    const productFrequencyMap: Record<string, { productId: string; name: string; count: number; totalQty: number }> = {};

    const orders = (customer as any).orders || [];
    for (const order of orders) {
      for (const item of order.items || []) {
        if (!productFrequencyMap[item.productId]) {
          productFrequencyMap[item.productId] = {
            productId: item.productId,
            name: item.productName,
            count: 0,
            totalQty: 0,
          };
        }
        productFrequencyMap[item.productId].count += 1;
        productFrequencyMap[item.productId].totalQty += item.quantity;
      }
    }

    const frequentProducts = Object.values(productFrequencyMap).sort((a, b) => b.count - a.count);

    res.json({
      success: true,
      data: {
        ...customer,
        frequentProducts,
      },
    });
  } catch (error) {
    next(error);
  }
});

// PUT /api/customers/:id
router.put('/:id', authenticate, requireBusiness, requireRole(['OWNER', 'STAFF']), validateBody(updateCustomerSchema), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const existing = await prisma.customer.findFirst({
      where: { id, businessId: req.businessId },
    });

    if (!existing) {
      res.status(404).json({ success: false, message: 'Customer not found.' });
      return;
    }

    const { name, phone, email, address, notes } = req.body;

    if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
      res.status(400).json({ success: false, message: 'Customer name cannot be empty.' });
      return;
    }
    if (phone !== undefined && (typeof phone !== 'string' || !phone.trim())) {
      res.status(400).json({ success: false, message: 'Customer phone number cannot be empty.' });
      return;
    }

    const nextName = typeof name === 'string' ? name.trim() : existing.name;
    const nextPhone = typeof phone === 'string' ? phone.trim() : existing.phone;

    if (nextPhone !== existing.phone) {
      const duplicate = await prisma.customer.findFirst({
        where: {
          businessId: req.businessId,
          id: { not: existing.id },
          phone: nextPhone,
        },
      });
      if (duplicate) {
        res.status(400).json({ success: false, message: `Customer with phone ${nextPhone} already exists.` });
        return;
      }
    }

    const optionalText = (value: any): string | null | undefined => {
      if (value === undefined) return undefined;
      if (typeof value !== 'string') return null;
      const trimmed = value.trim();
      return trimmed || null;
    };

    const updated = await prisma.customer.update({
      where: { id: existing.id },
      data: {
        name: nextName,
        phone: nextPhone,
        email: email === undefined ? undefined : (typeof email === 'string' ? email.trim().toLowerCase() || null : null),
        address: optionalText(address),
        notes: optionalText(notes),
      },
    });

    res.json({ success: true, data: updated, message: `Customer ${updated.name} updated.` });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/customers/:id
router.delete('/:id', authenticate, requireBusiness, requireRole(['OWNER', 'STAFF']), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const existing = await prisma.customer.findFirst({
      where: { id, businessId: req.businessId },
    });

    if (!existing) {
      res.status(404).json({ success: false, message: 'Customer not found.' });
      return;
    }

    // Keep order history intact; only detach it from the removed profile.
    await prisma.$transaction([
      prisma.order.updateMany({
        where: { customerId: existing.id },
        data: { customerId: null },
      }),
      prisma.customer.delete({ where: { id: existing.id } }),
    ]);

    res.json({
      success: true,
      message: `Customer ${existing.name} removed. Order history was preserved.`,
    });
  } catch (error) {
    next(error);
  }
});

export default router;
