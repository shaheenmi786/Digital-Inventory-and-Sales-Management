import { Router, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import { prisma } from '../prisma/client';
import { authenticate, AuthenticatedRequest, requireBusiness, requireRole } from '../middlewares/auth';
import { validateBody } from '../middlewares/validate';
import { updateBusinessSchema, createStaffSchema } from '../validators/schemas';

const router = Router();

// GET /api/business
router.get('/', authenticate, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    let business = null;
    if (req.businessId) {
      business = await prisma.business.findUnique({
        where: { id: req.businessId },
        include: {
          ...(req.user?.role === 'OWNER' && {
            members: {
              select: { id: true, name: true, email: true, phone: true, role: true, createdAt: true },
            },
          }),
        },
      });
    }

    if (!business && req.user?.role === 'OWNER') {
      business = await prisma.business.findFirst({
        where: { ownerId: req.user.id },
        include: {
          members: {
            select: { id: true, name: true, email: true, phone: true, role: true, createdAt: true },
          },
        },
      });
    }

    if (!business) {
      res.status(404).json({ success: false, message: 'Business profile not found.' });
      return;
    }

    res.json({ success: true, data: business });
  } catch (error) {
    next(error);
  }
});

// PUT /api/business
router.put('/', authenticate, requireBusiness, requireRole(['OWNER']), validateBody(updateBusinessSchema), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const {
      name,
      email,
      phone,
      location,
      category,
      businessType,
      logoUrl,
      description,
      currency,
      lowStockThreshold,
      taxRate,
    } = req.body;

    let parsedLowStockThreshold: number | undefined = undefined;
    if (lowStockThreshold !== undefined) {
      parsedLowStockThreshold = parseFloat(lowStockThreshold);
      if (isNaN(parsedLowStockThreshold) || parsedLowStockThreshold < 0) {
        res.status(400).json({ success: false, message: 'Low-stock threshold must be a non-negative number.' });
        return;
      }
    }

    let parsedTaxRate: number | undefined = undefined;
    if (taxRate !== undefined) {
      parsedTaxRate = parseFloat(taxRate);
      if (isNaN(parsedTaxRate) || parsedTaxRate < 0 || parsedTaxRate > 100) {
        res.status(400).json({ success: false, message: 'Tax rate must be between 0 and 100.' });
        return;
      }
    }

    const updated = await prisma.business.update({
      where: { id: req.businessId },
      data: {
        name: name || undefined,
        email: email || undefined,
        phone: phone || undefined,
        location: location || undefined,
        category: category || undefined,
        businessType: businessType || undefined,
        logoUrl: logoUrl !== undefined ? logoUrl : undefined,
        description: description !== undefined ? description : undefined,
        currency: currency || undefined,
        lowStockThreshold: parsedLowStockThreshold,
        taxRate: parsedTaxRate,
      },
    });

    res.json({ success: true, data: updated, message: 'Business settings updated.' });
  } catch (error) {
    next(error);
  }
});

// POST /api/business/staff
router.post('/staff', authenticate, requireBusiness, requireRole(['OWNER']), validateBody(createStaffSchema), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const { name, email, password, phone, role } = req.body;

    if (!name || !email || !password) {
      res.status(400).json({ success: false, message: 'Name, email, and password are required for staff members.' });
      return;
    }

    const existingUser = await prisma.user.findUnique({ where: { email: email.toLowerCase() } });
    if (existingUser) {
      res.status(400).json({ success: false, message: 'A user with this email already exists.' });
      return;
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const newStaff = await prisma.user.create({
      data: {
        name,
        email: email.toLowerCase(),
        password: hashedPassword,
        phone: phone || undefined,
        role: role === 'OWNER' ? 'OWNER' : 'STAFF',
        businessId: req.businessId,
        isEmailVerified: true,
      },
    });

    res.status(201).json({
      success: true,
      data: {
        id: newStaff.id,
        name: newStaff.name,
        email: newStaff.email,
        phone: newStaff.phone,
        role: newStaff.role,
      },
      message: `Staff member ${newStaff.name} created successfully.`,
    });
  } catch (error) {
    next(error);
  }
});

export default router;

