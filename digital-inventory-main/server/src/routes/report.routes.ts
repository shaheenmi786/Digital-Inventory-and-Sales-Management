import { Router, Response, NextFunction } from 'express';
import { prisma } from '../prisma/client';
import { authenticate, AuthenticatedRequest, requireBusiness, requireRole } from '../middlewares/auth';

const router = Router();

// GET /api/reports/dashboard
router.get('/dashboard', authenticate, requireBusiness, requireRole(['OWNER']), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const { timeframe = 'monthly' } = req.query;
    const businessId = req.businessId!;

    // Date range calculations
    const now = new Date();
    let startDate = new Date();

    if (timeframe === 'daily') {
      startDate.setHours(0, 0, 0, 0);
    } else if (timeframe === 'weekly') {
      startDate.setDate(now.getDate() - 7);
    } else if (timeframe === 'monthly') {
      startDate.setMonth(now.getMonth() - 1);
    } else if (timeframe === 'yearly') {
      startDate.setFullYear(now.getFullYear() - 1);
    }

    // Product stock metrics
    const [totalProducts, availableProducts, lowStockProducts, outOfStockProducts] = await Promise.all([
      prisma.product.count({ where: { businessId, isArchived: false } }),
      prisma.product.count({ where: { businessId, isArchived: false, stockStatus: 'AVAILABLE' } }),
      prisma.product.count({ where: { businessId, isArchived: false, stockStatus: 'LOW_STOCK' } }),
      prisma.product.count({ where: { businessId, isArchived: false, stockStatus: 'OUT_OF_STOCK' } }),
    ]);

    // Orders in timeframe vs total
    const [timeframeOrders, allOrdersCount] = await Promise.all([
      prisma.order.findMany({
        where: {
          businessId,
          status: { notIn: ['CANCELLED', 'RETURNED'] },
          createdAt: { gte: startDate },
        },
        include: { items: true, payments: true },
      }),
      prisma.order.count({ where: { businessId } }),
    ]);

    const totalRevenue = timeframeOrders.reduce((sum, order) => sum + order.totalAmount, 0);
    const totalOrders = timeframeOrders.length;

    // Out of stock product list
    const outOfStockList = await prisma.product.findMany({
      where: { businessId, isArchived: false, stockStatus: 'OUT_OF_STOCK' },
      take: 10,
    });

    // Recent orders
    const recentOrders = await prisma.order.findMany({
      where: { businessId },
      orderBy: { createdAt: 'desc' },
      take: 8,
      include: { customer: true, items: true, payments: true },
    });

    // Urgent pending deliveries with deadline countdown
    const pendingOrdersWithDeadlines = await prisma.order.findMany({
      where: {
        businessId,
        status: { in: ['PENDING', 'CONFIRMED', 'PROCESSING', 'READY_FOR_DELIVERY'] },
      },
      orderBy: { deliveryDeadline: 'asc' },
      take: 6,
      include: { customer: true },
    });

    const urgentDeliveries = pendingOrdersWithDeadlines.map((order) => {
      let isOverdue = false;
      let remainingMinutes: number | null = null;

      if (order.deliveryDeadline) {
        const diffMs = new Date(order.deliveryDeadline).getTime() - Date.now();
        remainingMinutes = Math.round(diffMs / 60000);
        isOverdue = diffMs < 0;
      }

      return {
        id: order.id,
        orderNumber: order.orderNumber,
        totalAmount: order.totalAmount,
        status: order.status,
        deliveryDeadline: order.deliveryDeadline,
        isOverdue,
        remainingMinutes,
        customer: order.customer ? { name: order.customer.name, phone: order.customer.phone } : undefined,
        createdAt: order.createdAt,
      };
    });

    // Build Chart Series Data
    const chartPointsMap: Record<string, { label: string; revenue: number; orders: number }> = {};

    if (timeframe === 'daily') {
      for (let h = 8; h <= 22; h += 2) {
        const label = `${h}:00`;
        chartPointsMap[label] = { label, revenue: 0, orders: 0 };
      }
    } else if (timeframe === 'weekly') {
      const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      for (let i = 6; i >= 0; i--) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        const label = days[d.getDay()];
        chartPointsMap[label] = { label, revenue: 0, orders: 0 };
      }
    } else if (timeframe === 'monthly') {
      for (let w = 1; w <= 4; w++) {
        const label = `Week ${w}`;
        chartPointsMap[label] = { label, revenue: 0, orders: 0 };
      }
    } else {
      const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      for (let m = 0; m < 12; m++) {
        const label = months[m];
        chartPointsMap[label] = { label, revenue: 0, orders: 0 };
      }
    }

    // Populate chart from actual timeframe orders
    for (const order of timeframeOrders) {
      const orderDate = new Date(order.createdAt);
      let key = '';

      if (timeframe === 'daily') {
        const hour = Math.floor(orderDate.getHours() / 2) * 2;
        key = `${hour}:00`;
      } else if (timeframe === 'weekly') {
        const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
        key = days[orderDate.getDay()];
      } else if (timeframe === 'monthly') {
        const dayOfMonth = orderDate.getDate();
        const week = Math.min(4, Math.ceil(dayOfMonth / 7));
        key = `Week ${week}`;
      } else {
        const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        key = months[orderDate.getMonth()];
      }

      if (!chartPointsMap[key]) {
        chartPointsMap[key] = { label: key, revenue: 0, orders: 0 };
      }
      chartPointsMap[key].revenue += order.totalAmount;
      chartPointsMap[key].orders += 1;
    }

    const salesChart = Object.values(chartPointsMap);

    res.json({
      success: true,
      data: {
        stats: {
          totalRevenue,
          totalOrders,
          totalProducts,
          availableProducts,
          lowStockProducts,
          outOfStockProducts,
          allOrdersCount,
        },
        salesChart,
        urgentDeliveries,
        outOfStockList,
        recentOrders,
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/reports/sales
router.get('/sales', authenticate, requireBusiness, requireRole(['OWNER']), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const { timeframe = 'monthly', startDate: startQuery, endDate: endQuery } = req.query;
    const businessId = req.businessId!;

    let startDate = typeof startQuery === 'string' && startQuery.trim() && !isNaN(Date.parse(startQuery))
      ? new Date(startQuery)
      : new Date();
    let endDate = typeof endQuery === 'string' && endQuery.trim() && !isNaN(Date.parse(endQuery))
      ? new Date(endQuery)
      : new Date();

    if (typeof endQuery === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(endQuery.trim())) {
      endDate.setHours(23, 59, 59, 999);
    }

    if (typeof startQuery !== 'string' || !startQuery.trim() || isNaN(Date.parse(startQuery))) {
      if (timeframe === 'daily') startDate.setHours(0, 0, 0, 0);
      else if (timeframe === 'weekly') startDate.setDate(endDate.getDate() - 7);
      else if (timeframe === 'monthly') startDate.setMonth(endDate.getMonth() - 1);
      else if (timeframe === 'yearly') startDate.setFullYear(endDate.getFullYear() - 1);
    }

    const orders = await prisma.order.findMany({
      where: {
        businessId,
        status: { notIn: ['CANCELLED', 'RETURNED'] },
        createdAt: { gte: startDate, lte: endDate },
      },
      include: {
        customer: true,
        items: { include: { product: true } },
        payments: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    const totalOrders = orders.length;
    const totalRevenue = orders.reduce((sum, o) => sum + o.totalAmount, 0);
    const averageOrderValue = totalOrders > 0 ? Math.round(totalRevenue / totalOrders) : 0;

    // Calculate profit = sum(subtotal - costPrice * quantity)
    let totalCost = 0;
    const productStatsMap: Record<string, { id: string; name: string; quantity: number; revenue: number }> = {};
    const categoryStatsMap: Record<string, { category: string; total: number; count: number }> = {};
    const paymentStatsMap: Record<string, { method: string; amount: number; count: number }> = {};

    for (const order of orders) {
      for (const item of order.items) {
        totalCost += (item.costPrice || 0) * item.quantity;

        // Top products
        if (!productStatsMap[item.productId]) {
          productStatsMap[item.productId] = {
            id: item.productId,
            name: item.productName,
            quantity: 0,
            revenue: 0,
          };
        }
        productStatsMap[item.productId].quantity += item.quantity;
        productStatsMap[item.productId].revenue += item.subtotal;

        // Category breakdown
        const cat = item.product?.categoryName || 'General Grocery';
        if (!categoryStatsMap[cat]) {
          categoryStatsMap[cat] = { category: cat, total: 0, count: 0 };
        }
        categoryStatsMap[cat].total += item.subtotal;
        categoryStatsMap[cat].count += 1;
      }

      // Payments
      for (const pay of order.payments) {
        const method = pay.method || 'CASH';
        if (!paymentStatsMap[method]) {
          paymentStatsMap[method] = { method, amount: 0, count: 0 };
        }
        paymentStatsMap[method].amount += pay.amount;
        paymentStatsMap[method].count += 1;
      }
    }

    const totalProfit = Math.max(0, totalRevenue - totalCost);
    const topProducts = Object.values(productStatsMap).sort((a, b) => b.revenue - a.revenue).slice(0, 8);
    const bestSellingProducts = Object.values(productStatsMap).sort((a, b) => b.quantity - a.quantity).slice(0, 8);
    const categoryBreakdown = Object.values(categoryStatsMap).sort((a, b) => b.total - a.total);
    const salesByCategory = categoryBreakdown.map((c) => ({
      name: c.category,
      count: c.count,
      revenue: c.total,
    }));
    const paymentBreakdown = Object.values(paymentStatsMap).sort((a, b) => b.amount - a.amount);
    const transactions = orders.map((ord) => ({
      id: ord.id,
      orderNumber: ord.orderNumber,
      date: ord.createdAt,
      customerName: ord.customer?.name || 'Walk-in',
      customerPhone: ord.customer?.phone || 'Direct Checkout',
      items: (ord.items || []).map((it) => `${it.productName} (x${it.quantity})`).join(', '),
      status: ord.status,
      totalAmount: ord.totalAmount,
    }));

    // Sales trend
    const salesTrendMap: Record<string, { label: string; revenue: number; orders: number }> = {};
    for (const order of orders) {
      const d = new Date(order.createdAt).toISOString().split('T')[0];
      if (!salesTrendMap[d]) {
        salesTrendMap[d] = { label: d, revenue: 0, orders: 0 };
      }
      salesTrendMap[d].revenue += order.totalAmount;
      salesTrendMap[d].orders += 1;
    }
    const salesTrend = Object.values(salesTrendMap).sort((a, b) => a.label.localeCompare(b.label));

    res.json({
      success: true,
      data: {
        summary: {
          totalRevenue,
          totalOrders,
          averageOrderValue,
          totalProfit,
        },
        totalRevenue,
        totalOrders,
        averageOrderValue,
        totalProfit,
        salesTrend,
        topProducts,
        bestSellingProducts,
        categoryBreakdown,
        salesByCategory,
        paymentBreakdown,
        transactions,
      },
    });
  } catch (error) {
    next(error);
  }
});

// GET /api/reports/export-csv
router.get('/export-csv', authenticate, requireBusiness, requireRole(['OWNER']), async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const { timeframe, startDate: startQuery, endDate: endQuery } = req.query;
    const businessId = req.businessId!;

    let startDate: Date | undefined = undefined;
    let endDate: Date | undefined = undefined;

    if (startQuery && typeof startQuery === 'string' && !isNaN(Date.parse(startQuery))) {
      startDate = new Date(startQuery);
    }
    if (endQuery && typeof endQuery === 'string' && !isNaN(Date.parse(endQuery))) {
      endDate = new Date(endQuery);
    }

    if (!startDate && timeframe && typeof timeframe === 'string') {
      const now = new Date();
      if (timeframe === 'daily') {
        startDate = new Date();
        startDate.setHours(0, 0, 0, 0);
      } else if (timeframe === 'weekly') {
        startDate = new Date();
        startDate.setDate(now.getDate() - 7);
      } else if (timeframe === 'monthly') {
        startDate = new Date();
        startDate.setMonth(now.getMonth() - 1);
      } else if (timeframe === 'yearly') {
        startDate = new Date();
        startDate.setFullYear(now.getFullYear() - 1);
      }
    }

    const where: any = { businessId };
    if (startDate || endDate) {
      where.createdAt = {};
      if (startDate) where.createdAt.gte = startDate;
      if (endDate) where.createdAt.lte = endDate;
    }

    const orders = await prisma.order.findMany({
      where,
      include: {
        customer: true,
        items: true,
        payments: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    let csv = 'Order Number,Date,Customer Name,Customer Phone,Items,Total Amount,Status,Payment Method\n';
    for (const ord of orders) {
      const itemsSummary = (ord.items || [])
        .map((i) => `${i.productName} (x${i.quantity})`)
        .join('; ')
        .replace(/"/g, '""');
      const custName = (ord.customer?.name || 'Walk-in').replace(/"/g, '""');
      const custPhone = (ord.customer?.phone || '').replace(/"/g, '""');
      const paymentMethod = (ord.payments?.[0]?.method || 'CASH').replace(/"/g, '""');
      const dateStr = ord.createdAt.toISOString();
      const totalAmountStr = ord.totalAmount.toFixed(2);
      const statusStr = (ord.status || 'CONFIRMED').replace(/"/g, '""');

      csv += `"${ord.orderNumber}","${dateStr}","${custName}","${custPhone}","${itemsSummary}",${totalAmountStr},"${statusStr}","${paymentMethod}"\n`;
    }

    const filename = `sales-report-${timeframe || 'all'}-${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.status(200).send(csv);
  } catch (error) {
    next(error);
  }
});

export default router;

