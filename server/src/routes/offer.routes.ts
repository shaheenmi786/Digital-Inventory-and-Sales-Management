import { Router, Response, NextFunction } from 'express';
import { prisma } from '../prisma/client';
import { authenticate, AuthenticatedRequest, requireBusiness, requireRole } from '../middlewares/auth';
import { validateBody } from '../middlewares/validate';
import { createOfferSchema, updateOfferSchema } from '../validators/schemas';

const router = Router();

// GET /api/offers
router.get('/', authenticate, requireBusiness, requireRole(['OWNER', 'STAFF']), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const offers = await prisma.offer.findMany({
      where: { businessId: req.businessId },
      orderBy: { createdAt: 'desc' },
    });

    const parsedOffers = offers.map((o) => ({
      ...o,
      eligibleCategories: JSON.parse(o.eligibleCategories || '[]'),
      eligibleProducts: JSON.parse(o.eligibleProducts || '[]'),
    }));

    res.json({ success: true, count: parsedOffers.length, data: parsedOffers });
  } catch (error) {
    next(error);
  }
});

// POST /api/offers
router.post('/', authenticate, requireBusiness, requireRole(['OWNER']), validateBody(createOfferSchema), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const {
      title,
      description,
      discountType = 'PERCENTAGE',
      discountValue,
      startDate,
      endDate,
      eligibleCategories = [],
      eligibleProducts = [],
    } = req.body;

    if (!title || typeof title !== 'string' || !title.trim() || discountValue === undefined || !endDate) {
      res.status(400).json({ success: false, message: 'Title, discount value, and end date are required.' });
      return;
    }

    if (!['PERCENTAGE', 'FIXED_AMOUNT'].includes(discountType)) {
      res.status(400).json({ success: false, message: 'Discount type must be PERCENTAGE or FIXED_AMOUNT.' });
      return;
    }

    const parsedDiscountValue = parseFloat(discountValue);
    if (isNaN(parsedDiscountValue) || parsedDiscountValue < 0) {
      res.status(400).json({ success: false, message: 'Discount value must be a non-negative number.' });
      return;
    }

    if (discountType === 'PERCENTAGE' && parsedDiscountValue > 100) {
      res.status(400).json({ success: false, message: 'Percentage discount cannot exceed 100%.' });
      return;
    }

    const parsedStart = startDate ? new Date(startDate) : new Date();
    const parsedEnd = new Date(endDate);
    if (isNaN(parsedStart.getTime()) || isNaN(parsedEnd.getTime())) {
      res.status(400).json({ success: false, message: 'Invalid offer start or end date.' });
      return;
    }
    if (parsedEnd < parsedStart) {
      res.status(400).json({ success: false, message: 'Offer end date must be on or after start date.' });
      return;
    }

    const categoriesArr = Array.isArray(eligibleCategories) ? eligibleCategories : [];
    const productsArr = Array.isArray(eligibleProducts) ? eligibleProducts : [];

    const offer = await prisma.offer.create({
      data: {
        businessId: req.businessId!,
        title: title.trim(),
        description: typeof description === 'string' && description.trim() ? description.trim() : undefined,
        discountType,
        discountValue: parsedDiscountValue,
        startDate: parsedStart,
        endDate: parsedEnd,
        eligibleCategories: JSON.stringify(categoriesArr),
        eligibleProducts: JSON.stringify(productsArr),
        isActive: true,
      },
    });

    res.status(201).json({
      success: true,
      data: {
        ...offer,
        eligibleCategories: categoriesArr,
        eligibleProducts: productsArr,
      },
      message: `Offer "${offer.title}" created.`,
    });
  } catch (error) {
    next(error);
  }
});

// PUT /api/offers/:id
router.put('/:id', authenticate, requireBusiness, requireRole(['OWNER']), validateBody(updateOfferSchema), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const existing = await prisma.offer.findFirst({
      where: { id, businessId: req.businessId },
    });

    if (!existing) {
      res.status(404).json({ success: false, message: 'Offer not found.' });
      return;
    }

    const {
      title,
      description,
      discountType,
      discountValue,
      startDate,
      endDate,
      eligibleCategories,
      eligibleProducts,
      isActive,
    } = req.body;

    if (title !== undefined && (typeof title !== 'string' || !title.trim())) {
      res.status(400).json({ success: false, message: 'Offer title cannot be empty.' });
      return;
    }

    const nextDiscountType = discountType ?? existing.discountType;
    if (!['PERCENTAGE', 'FIXED_AMOUNT'].includes(nextDiscountType)) {
      res.status(400).json({ success: false, message: 'Discount type must be PERCENTAGE or FIXED_AMOUNT.' });
      return;
    }

    let nextDiscountValue = existing.discountValue;
    if (discountValue !== undefined) {
      nextDiscountValue = parseFloat(discountValue);
      if (isNaN(nextDiscountValue) || nextDiscountValue < 0) {
        res.status(400).json({ success: false, message: 'Discount value must be a non-negative number.' });
        return;
      }
    }
    if (nextDiscountType === 'PERCENTAGE' && nextDiscountValue > 100) {
      res.status(400).json({ success: false, message: 'Percentage discount cannot exceed 100%.' });
      return;
    }

    const nextStartDate = startDate !== undefined ? new Date(startDate) : existing.startDate;
    const nextEndDate = endDate !== undefined ? new Date(endDate) : existing.endDate;
    if (isNaN(nextStartDate.getTime()) || isNaN(nextEndDate.getTime())) {
      res.status(400).json({ success: false, message: 'Invalid offer start or end date.' });
      return;
    }
    if (nextEndDate < nextStartDate) {
      res.status(400).json({ success: false, message: 'Offer end date must be on or after start date.' });
      return;
    }

    const parsedCategories = eligibleCategories !== undefined
      ? (Array.isArray(eligibleCategories) ? eligibleCategories : [])
      : JSON.parse(existing.eligibleCategories || '[]');
    const parsedProducts = eligibleProducts !== undefined
      ? (Array.isArray(eligibleProducts) ? eligibleProducts : [])
      : JSON.parse(existing.eligibleProducts || '[]');

    const updated = await prisma.offer.update({
      where: { id: existing.id },
      data: {
        title: typeof title === 'string' ? title.trim() : undefined,
        description: description !== undefined ? (typeof description === 'string' ? description.trim() || null : null) : undefined,
        discountType: nextDiscountType,
        discountValue: nextDiscountValue,
        startDate: nextStartDate,
        endDate: nextEndDate,
        eligibleCategories: eligibleCategories !== undefined ? JSON.stringify(parsedCategories) : undefined,
        eligibleProducts: eligibleProducts !== undefined ? JSON.stringify(parsedProducts) : undefined,
        isActive: isActive !== undefined ? Boolean(isActive) : undefined,
      },
    });

    res.json({
      success: true,
      data: {
        ...updated,
        eligibleCategories: parsedCategories,
        eligibleProducts: parsedProducts,
      },
      message: `Offer "${updated.title}" updated.`,
    });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/offers/:id
router.delete('/:id', authenticate, requireBusiness, requireRole(['OWNER']), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const existing = await prisma.offer.findFirst({
      where: { id, businessId: req.businessId },
    });

    if (!existing) {
      res.status(404).json({ success: false, message: 'Offer not found.' });
      return;
    }

    await prisma.offer.delete({ where: { id: existing.id } });
    res.json({ success: true, message: `Offer "${existing.title}" deleted.` });
  } catch (error) {
    next(error);
  }
});

export default router;

