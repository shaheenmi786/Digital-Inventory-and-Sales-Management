import { Router, Response, NextFunction } from 'express';
import { prisma } from '../prisma/client';
import { authenticate, AuthenticatedRequest, requireBusiness, requireRole } from '../middlewares/auth';
import { validateBody } from '../middlewares/validate';
import { createOrderSchema, updateOrderStatusSchema } from '../validators/schemas';

const router = Router();

const hideOrderCosts = <
  T extends { items: Array<{ costPrice: number; product?: { purchasePrice: number } | null }> }
>(order: T) => ({
  ...order,
  items: order.items.map((item) => {
    const { costPrice, ...itemDetails } = item;
    if (!item.product) return itemDetails;
    const { purchasePrice, ...productDetails } = item.product;
    return { ...itemDetails, product: productDetails };
  }),
});

const calculateStockStatus = (quantity: number, reorderLevel: number): 'AVAILABLE' | 'LOW_STOCK' | 'OUT_OF_STOCK' => {
  if (quantity <= 0) return 'OUT_OF_STOCK';
  if (quantity <= reorderLevel) return 'LOW_STOCK';
  return 'AVAILABLE';
};

// GET /api/orders
router.get('/', authenticate, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const { status, search, limit = 100 } = req.query;
    const isCustomer = req.user?.role === 'CUSTOMER';

    // Staff and Owners strictly require an active Kirana business
    if (!isCustomer && !req.businessId) {
      res.status(403).json({ success: false, message: 'No registered Kirana business associated with this account.' });
      return;
    }

    const where: any = {};

    if (req.businessId) {
      where.businessId = req.businessId;
    }

    // Protection against customer scraping / IDOR:
    // If user is CUSTOMER, strictly force query filter to only their own orders
    if (isCustomer) {
      const userPhone = req.user?.phone?.trim();
      const userEmail = req.user?.email?.trim();

      where.AND = [
        ...(where.AND || []),
        {
          OR: [
            { userId: req.user!.id },
            { customer: { userId: req.user!.id } },
            ...(userPhone ? [{ customer: { phone: userPhone } }] : []),
            ...(userEmail ? [{ customer: { email: userEmail } }] : []),
          ],
        },
      ];
    }

    if (status && typeof status === 'string' && status.trim() !== '') {
      where.status = status.trim();
    }

    if (search && typeof search === 'string' && search.trim() !== '') {
      const q = search.trim();
      const searchCondition = {
        OR: [
          { orderNumber: { contains: q } },
          { customer: { name: { contains: q } } },
          { customer: { phone: { contains: q } } },
        ],
      };
      if (where.AND) {
        where.AND.push(searchCondition);
      } else {
        where.AND = [searchCondition];
      }
    }

    const orders = await prisma.order.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: parseInt(limit as string, 10) || 100,
      include: {
        customer: true,
        items: {
          include: { product: true },
        },
        payments: true,
      },
    });

    const now = new Date().getTime();
    const formattedOrders = orders.map((order) => {
      let isOverdue = false;
      let remainingMinutes: number | null = null;

      if (order.deliveryDeadline && order.status !== 'DELIVERED' && order.status !== 'CANCELLED') {
        const deadlineTime = new Date(order.deliveryDeadline).getTime();
        const diffMs = deadlineTime - now;
        remainingMinutes = Math.round(diffMs / 60000);
        isOverdue = diffMs < 0;
      }

      return {
        ...order,
        isOverdue,
        remainingMinutes,
      };
    });

    // Wholesome costs should only be visible to OWNER; hide from STAFF and CUSTOMER
    const data = req.user?.role === 'OWNER'
      ? formattedOrders
      : formattedOrders.map(hideOrderCosts);

    res.json({ success: true, count: formattedOrders.length, data });
  } catch (error) {
    next(error);
  }
});

// GET /api/orders/:id
router.get('/:id', authenticate, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const isCustomer = req.user?.role === 'CUSTOMER';

    if (!isCustomer && !req.businessId) {
      res.status(403).json({ success: false, message: 'No registered Kirana business associated with this account.' });
      return;
    }

    const where: any = {
      OR: [{ id }, { orderNumber: id }],
    };
    if (req.businessId) {
      where.businessId = req.businessId;
    }

    const order = await prisma.order.findFirst({
      where,
      include: {
        customer: true,
        items: {
          include: { product: true },
        },
        payments: true,
      },
    });

    if (!order) {
      res.status(404).json({ success: false, message: 'Order not found.' });
      return;
    }

    // Role check for customer: IDOR & scraping prevention
    if (isCustomer) {
      const userPhone = req.user?.phone?.trim();
      const userEmail = req.user?.email?.trim();
      const isOwner =
        order.userId === req.user!.id ||
        (order.customer && (
          order.customer.userId === req.user!.id ||
          (userPhone && order.customer.phone === userPhone) ||
          (userEmail && order.customer.email === userEmail)
        ));

      if (!isOwner) {
        res.status(403).json({ success: false, message: 'Access denied: you can only view your own orders.' });
        return;
      }
    }

    const data = req.user?.role === 'OWNER' ? order : hideOrderCosts(order);
    res.json({
      success: true,
      data,
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/orders (POS Checkout & Order Processing - Wrapped in atomic prisma.$transaction)
router.post('/', authenticate, requireBusiness, validateBody(createOrderSchema), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const {
      customerId,
      customerName = 'Walk-in Customer',
      customerPhone,
      customerAddress,
      items,
      discountAmount = 0,
      offerId,
      paymentMethod = 'CASH',
      deliveryDeadline,
      deliveryAddress,
      notes,
    } = req.body;

    if (!items || !Array.isArray(items) || items.length === 0) {
      res.status(400).json({ success: false, message: 'Order must contain at least one item.' });
      return;
    }

    if (discountAmount !== undefined && discountAmount !== null && discountAmount !== '') {
      const parsedDiscount = parseFloat(discountAmount);
      if (isNaN(parsedDiscount) || parsedDiscount < 0) {
        res.status(400).json({ success: false, message: 'Discount amount must be a non-negative number.' });
        return;
      }
    }

    // Atomic transaction: product lookups, stock decrements, order & payment creation, inventory ledger logging
    const createdOrder = await prisma.$transaction(async (tx) => {
      const business = await tx.business.findUnique({
        where: { id: req.businessId },
      });

      if (!business) {
        const err = new Error('Business not found.') as any;
        err.statusCode = 404;
        throw err;
      }

      // Resolve or create Customer within the transaction
      let resolvedCustomerId = customerId;
      if (!resolvedCustomerId && customerPhone) {
        const trimmedPhone = customerPhone.trim();
        let cust = await tx.customer.findFirst({
          where: { businessId: req.businessId, phone: trimmedPhone },
        });

        if (!cust) {
          const matchedUser = await tx.user.findFirst({
            where: { role: 'CUSTOMER', phone: trimmedPhone },
          });

          cust = await tx.customer.create({
            data: {
              businessId: req.businessId!,
              userId: matchedUser?.id || undefined,
              name: customerName,
              phone: trimmedPhone,
              address: customerAddress || deliveryAddress || undefined,
            },
          });
        } else if (!cust.userId) {
          const matchedUser = await tx.user.findFirst({
            where: { role: 'CUSTOMER', phone: trimmedPhone },
          });
          if (matchedUser) {
            cust = await tx.customer.update({
              where: { id: cust.id },
              data: { userId: matchedUser.id },
            });
          }
        }
        resolvedCustomerId = cust.id;
      }

      // Compute subtotal and prepare items atomically
      let subtotal = 0;
      const preparedItems: {
        productId: string;
        productName: string;
        categoryName: string | null;
        unitPrice: number;
        costPrice: number;
        quantity: number;
        subtotal: number;
        newQty: number;
        newStatus: 'AVAILABLE' | 'LOW_STOCK' | 'OUT_OF_STOCK';
        reorderLevel: number;
        unitType: string;
      }[] = [];

      for (const item of items) {
        if (!item.productId || typeof item.productId !== 'string') {
          const err = new Error('Valid product ID is required for each item.') as any;
          err.statusCode = 400;
          throw err;
        }

        const prod = await tx.product.findFirst({
          where: { id: item.productId, businessId: req.businessId, isArchived: false },
        });

        if (!prod) {
          const err = new Error(`Product not found or unavailable: ${item.productId}`) as any;
          err.statusCode = 400;
          throw err;
        }

        const itemQty = parseFloat(item.quantity);
        if (isNaN(itemQty) || itemQty <= 0) {
          const err = new Error(`Invalid quantity for product ${prod.name}. Must be greater than zero.`) as any;
          err.statusCode = 400;
          throw err;
        }

        if (itemQty > prod.quantity) {
          const err = new Error(
            `Insufficient stock for ${prod.name}. Available: ${prod.quantity} ${prod.unitType}, requested: ${itemQty} ${prod.unitType}.`
          ) as any;
          err.statusCode = 400;
          throw err;
        }

        // Strictly enforce database price lookup: catalog price, NEVER trust client-provided unitPrice
        const unitPrice = prod.sellingPrice;
        const itemSubtotal = Math.round(unitPrice * itemQty * 100) / 100;

        subtotal += itemSubtotal;
        const newQty = Math.max(0, prod.quantity - itemQty);
        const newStatus = calculateStockStatus(newQty, prod.reorderLevel);

        // Decrement product inventory atomically inside the transaction
        await tx.product.update({
          where: { id: prod.id },
          data: {
            quantity: newQty,
            stockStatus: newStatus,
          },
        });

        preparedItems.push({
          productId: prod.id,
          productName: prod.name,
          categoryName: prod.categoryName,
          unitPrice,
          costPrice: prod.purchasePrice,
          quantity: itemQty,
          subtotal: itemSubtotal,
          newQty,
          newStatus,
          reorderLevel: prod.reorderLevel,
          unitType: prod.unitType,
        });
      }

      // If promotional offerId is provided, validate offer and calculate discount
      let appliedOffer: any = null;
      let calculatedOfferDiscount = 0;

      if (offerId && typeof offerId === 'string' && offerId.trim()) {
        const offer = await tx.offer.findFirst({
          where: { id: offerId.trim(), businessId: req.businessId },
        });

        if (!offer) {
          const err = new Error('Promotional offer not found.') as any;
          err.statusCode = 404;
          throw err;
        }

        if (!offer.isActive) {
          const err = new Error(`Promotional offer "${offer.title}" is inactive.`) as any;
          err.statusCode = 400;
          throw err;
        }

        const now = new Date();
        if (now < new Date(offer.startDate)) {
          const err = new Error(`Promotional offer "${offer.title}" has not started yet.`) as any;
          err.statusCode = 400;
          throw err;
        }

        if (now > new Date(offer.endDate)) {
          const err = new Error(`Promotional offer "${offer.title}" has expired.`) as any;
          err.statusCode = 400;
          throw err;
        }

        appliedOffer = offer;

        let eligibleProducts: string[] = [];
        let eligibleCategories: string[] = [];
        try {
          eligibleProducts = Array.isArray(offer.eligibleProducts)
            ? offer.eligibleProducts
            : JSON.parse(offer.eligibleProducts || '[]');
        } catch {}
        try {
          eligibleCategories = Array.isArray(offer.eligibleCategories)
            ? offer.eligibleCategories
            : JSON.parse(offer.eligibleCategories || '[]');
        } catch {}

        const hasRestrictions = eligibleProducts.length > 0 || eligibleCategories.length > 0;
        let eligibleSubtotal = 0;

        for (const it of preparedItems) {
          let isEligible = false;
          if (!hasRestrictions) {
            isEligible = true;
          } else {
            if (eligibleProducts.length > 0 && eligibleProducts.includes(it.productId)) {
              isEligible = true;
            }
            if (eligibleCategories.length > 0 && it.categoryName && eligibleCategories.includes(it.categoryName)) {
              isEligible = true;
            }
          }
          if (isEligible) {
            eligibleSubtotal += it.subtotal;
          }
        }

        if (eligibleSubtotal > 0) {
          if (offer.discountType === 'PERCENTAGE') {
            calculatedOfferDiscount = Math.min(
              eligibleSubtotal,
              Math.round((eligibleSubtotal * offer.discountValue) / 100 * 100) / 100
            );
          } else if (offer.discountType === 'FIXED_AMOUNT') {
            calculatedOfferDiscount = Math.min(eligibleSubtotal, offer.discountValue);
          }
        }
      }

      // Compute total discount combining verified promotional offer and any additional manual cashier discount
      subtotal = Math.round(subtotal * 100) / 100;
      const manualDiscount = req.user?.role === 'CUSTOMER' ? 0 : Math.max(0, parseFloat(discountAmount) || 0);
      const discount = Math.min(
        subtotal,
        Math.round((calculatedOfferDiscount + (manualDiscount > calculatedOfferDiscount ? manualDiscount - calculatedOfferDiscount : 0)) * 100) / 100
      );
      const taxableAmount = Math.max(0, Math.round((subtotal - discount) * 100) / 100);
      const taxRate = business.taxRate ?? 5.0;
      const taxAmount = (taxableAmount * taxRate) / 100;
      const totalAmount = Math.round((taxableAmount + taxAmount) * 100) / 100;

      const orderNotes = appliedOffer
        ? (notes ? `${notes} (Offer: ${appliedOffer.title} -₹${calculatedOfferDiscount})` : `Offer: ${appliedOffer.title} (-₹${calculatedOfferDiscount})`)
        : (notes || undefined);

      // Generate collision-free order number scoped to business
      const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      let orderNumber = '';
      let isUnique = false;
      let attempts = 0;
      while (!isUnique && attempts < 10) {
        attempts++;
        const randomPart = Math.random().toString(36).substring(2, 6).toUpperCase();
        orderNumber = `ORD-${datePart}-${randomPart}`;
        const existing = await tx.order.findUnique({
          where: {
            businessId_orderNumber: {
              businessId: req.businessId!,
              orderNumber,
            },
          },
        });
        if (!existing) {
          isUnique = true;
        }
      }
      if (!isUnique) {
        orderNumber = `ORD-${datePart}-${Date.now().toString(36).toUpperCase()}`;
      }

      // Create Order with Items and Payment atomically inside transaction
      const order = await tx.order.create({
        data: {
          businessId: req.businessId!,
          customerId: resolvedCustomerId || undefined,
          userId: req.user?.role === 'CUSTOMER' ? req.user.id : (resolvedCustomerId ? (await tx.customer.findUnique({ where: { id: resolvedCustomerId } }))?.userId || undefined : undefined),
          orderNumber,
          subtotal,
          discountAmount: discount,
          taxAmount,
          totalAmount,
          status: 'CONFIRMED',
          deliveryDeadline: deliveryDeadline ? new Date(deliveryDeadline) : undefined,
          deliveryAddress: deliveryAddress || customerAddress || undefined,
          notes: orderNotes,
          items: {
            create: preparedItems.map((it) => ({
              productId: it.productId,
              productName: it.productName,
              unitPrice: it.unitPrice,
              costPrice: it.costPrice,
              quantity: it.quantity,
              subtotal: it.subtotal,
            })),
          },
          payments: {
            create: {
              amount: totalAmount,
              method: paymentMethod,
              status: 'COMPLETED',
            },
          },
        },
        include: {
          customer: true,
          items: { include: { product: true } },
          payments: true,
        },
      });

      // Deduct stock and log SALE transactions inside transaction
      for (const item of preparedItems) {
        await tx.inventoryTransaction.create({
          data: {
            businessId: req.businessId!,
            productId: item.productId,
            type: 'SALE',
            quantityDelta: -item.quantity,
            previousQuantity: item.newQty + item.quantity,
            newQuantity: item.newQty,
            referenceId: order.id,
            notes: `POS Sale Order #${orderNumber}`,
            performedById: req.user?.id,
          },
        });

        // Trigger notification if low stock / out of stock
        if (item.newStatus === 'OUT_OF_STOCK') {
          await tx.notification.create({
            data: {
              businessId: req.businessId!,
              type: 'OUT_OF_STOCK',
              title: `Stock Depleted: ${item.productName}`,
              message: `${item.productName} is now out of stock following order #${orderNumber}. Please reorder immediately.`,
              metadata: JSON.stringify({ productId: item.productId, orderId: order.id }),
            },
          });
        } else if (item.newStatus === 'LOW_STOCK') {
          await tx.notification.create({
            data: {
              businessId: req.businessId!,
              type: 'LOW_STOCK',
              title: `Low Stock Warning: ${item.productName}`,
              message: `${item.productName} has only ${item.newQty} ${item.unitType} remaining (below threshold of ${item.reorderLevel}).`,
              metadata: JSON.stringify({ productId: item.productId, orderId: order.id }),
            },
          });
        }
      }

      // Update customer spending stats if linked
      if (resolvedCustomerId) {
        await tx.customer.update({
          where: { id: resolvedCustomerId },
          data: {
            totalOrders: { increment: 1 },
            totalSpending: { increment: totalAmount },
            lastPurchaseDate: new Date(),
          },
        });
      }

      return order;
    });

    res.status(201).json({
      success: true,
      data: req.user?.role === 'OWNER' ? createdOrder : hideOrderCosts(createdOrder),
      message: `Sale Order #${createdOrder.orderNumber} processed successfully.`,
    });
  } catch (error: any) {
    if (error.statusCode) {
      res.status(error.statusCode).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
});

// PUT /api/orders/:id/status
router.put('/:id/status', authenticate, requireBusiness, requireRole(['OWNER', 'STAFF']), validateBody(updateOrderStatusSchema), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const { status } = req.body;

    const validStatuses = [
      'PENDING',
      'CONFIRMED',
      'PROCESSING',
      'READY_FOR_DELIVERY',
      'SHIPPED',
      'DELIVERED',
      'CANCELLED',
      'RETURNED',
    ];

    if (!status || !validStatuses.includes(status)) {
      res.status(400).json({ success: false, message: `Invalid status. Must be one of: ${validStatuses.join(', ')}` });
      return;
    }

    const updated = await prisma.$transaction(async (tx) => {
      const order = await tx.order.findFirst({
        where: {
          businessId: req.businessId,
          OR: [{ id }, { orderNumber: id }],
        },
        include: { items: true },
      });

      if (!order) {
        const err = new Error('Order not found.') as any;
        err.statusCode = 404;
        throw err;
      }

      // If order is cancelled or returned, atomically restore inventory if not already returned
      if ((status === 'CANCELLED' || status === 'RETURNED') && order.status !== 'CANCELLED' && order.status !== 'RETURNED') {
        const orderItems = (order as any).items || [];
        for (const item of orderItems) {
          const prod = await tx.product.findUnique({ where: { id: item.productId } });
          if (prod) {
            const restoredQty = prod.quantity + item.quantity;
            const restoredStatus = calculateStockStatus(restoredQty, prod.reorderLevel);

            await tx.product.update({
              where: { id: prod.id },
              data: { quantity: restoredQty, stockStatus: restoredStatus },
            });

            await tx.inventoryTransaction.create({
              data: {
                businessId: req.businessId!,
                productId: prod.id,
                type: status === 'CANCELLED' ? 'ADJUSTMENT' : 'RETURN',
                quantityDelta: item.quantity,
                previousQuantity: prod.quantity,
                newQuantity: restoredQty,
                referenceId: order.id,
                notes: `Order #${order.orderNumber} ${status.toLowerCase()} - inventory restored`,
                performedById: req.user?.id,
              },
            });
          }
        }
      }

      return await tx.order.update({
        where: { id: order.id },
        data: { status },
        include: {
          customer: true,
          items: { include: { product: true } },
          payments: true,
        },
      });
    });

    res.json({
      success: true,
      data: req.user?.role === 'OWNER' ? updated : hideOrderCosts(updated),
      message: `Order #${updated.orderNumber} status updated to ${status}.`,
    });
  } catch (error: any) {
    if (error.statusCode) {
      res.status(error.statusCode).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
});

export default router;
