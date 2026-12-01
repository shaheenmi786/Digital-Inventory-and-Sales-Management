import { Router, Response, NextFunction } from 'express';
import { prisma } from '../prisma/client';
import { authenticate, AuthenticatedRequest, requireBusiness, requireRole } from '../middlewares/auth';
import { validateBody } from '../middlewares/validate';
import { createCategorySchema, updateCategorySchema } from '../validators/schemas';

const router = Router();

// GET /api/categories
router.get('/', authenticate, requireBusiness, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const categories = await prisma.category.findMany({
      where: { businessId: req.businessId },
      orderBy: { name: 'asc' },
    });

    const categoriesWithCount = await Promise.all(
      categories.map(async (cat) => {
        const itemsCount = await prisma.product.count({
          where: {
            businessId: req.businessId,
            categoryName: cat.name,
            isArchived: false,
          },
        });
        return {
          ...cat,
          itemsCount,
        };
      })
    );

    res.json({ success: true, count: categoriesWithCount.length, data: categoriesWithCount });
  } catch (error) {
    next(error);
  }
});

// POST /api/categories
router.post('/', authenticate, requireBusiness, requireRole(['OWNER', 'STAFF']), validateBody(createCategorySchema), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const { name, nameKn, description, icon } = req.body;

    if (!name) {
      res.status(400).json({ success: false, message: 'Category name is required.' });
      return;
    }

    const category = await prisma.category.create({
      data: {
        businessId: req.businessId!,
        name: name.trim(),
        nameKn: nameKn ? nameKn.trim() : undefined,
        description: description || undefined,
        icon: icon || '📦',
      },
    });

    res.status(201).json({ success: true, data: category, message: `Category "${category.name}" created.` });
  } catch (error) {
    next(error);
  }
});

// PUT /api/categories/:id
router.put('/:id', authenticate, requireBusiness, requireRole(['OWNER', 'STAFF']), validateBody(updateCategorySchema), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const existing = await prisma.category.findFirst({
      where: { id, businessId: req.businessId },
    });

    if (!existing) {
      res.status(404).json({ success: false, message: 'Category not found.' });
      return;
    }

    const { name, nameKn, description, icon } = req.body;

    if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
      res.status(400).json({ success: false, message: 'Category name cannot be empty.' });
      return;
    }

    const nextName = typeof name === 'string' ? name.trim() : existing.name;

    if (nextName.toLowerCase() !== existing.name.toLowerCase()) {
      const siblings = await prisma.category.findMany({
        where: { businessId: req.businessId, id: { not: existing.id } },
        select: { name: true },
      });
      const duplicate = siblings.some((cat) => cat.name.toLowerCase() === nextName.toLowerCase());
      if (duplicate) {
        res.status(400).json({ success: false, message: `Category "${nextName}" already exists.` });
        return;
      }
    }

    // Product categories are stored as names on products, so a rename must
    // move its products with it to keep counts and filters consistent.
    const renamed = nextName !== existing.name;

    const updated = await prisma.$transaction(async (tx) => {
      if (renamed) {
        await tx.product.updateMany({
          where: { businessId: req.businessId, categoryName: existing.name },
          data: { categoryName: nextName },
        });
      }

      return tx.category.update({
        where: { id: existing.id },
        data: {
          name: renamed ? nextName : undefined,
          nameKn: nameKn !== undefined ? (typeof nameKn === 'string' ? nameKn.trim() || null : null) : undefined,
          description: description !== undefined ? (typeof description === 'string' ? description.trim() || null : null) : undefined,
          icon: icon !== undefined ? (typeof icon === 'string' && icon.trim() ? icon.trim() : '📦') : undefined,
        },
      });
    });

    res.json({ success: true, data: updated, message: `Category "${updated.name}" updated.` });
  } catch (error) {
    next(error);
  }
});

// DELETE /api/categories/:id
router.delete('/:id', authenticate, requireBusiness, requireRole(['OWNER', 'STAFF']), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const existing = await prisma.category.findFirst({
      where: { id, businessId: req.businessId },
    });

    if (!existing) {
      res.status(404).json({ success: false, message: 'Category not found.' });
      return;
    }

    const activeProducts = await prisma.product.count({
      where: {
        businessId: req.businessId,
        categoryName: existing.name,
        isArchived: false,
      },
    });

    if (activeProducts > 0) {
      res.status(400).json({
        success: false,
        message: `Cannot delete "${existing.name}" while ${activeProducts} active product(s) still use it. Reassign or archive those products first.`,
      });
      return;
    }

    await prisma.category.delete({ where: { id: existing.id } });
    res.json({ success: true, message: `Category "${existing.name}" deleted.` });
  } catch (error) {
    next(error);
  }
});

export default router;

