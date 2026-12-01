import { PrismaClient } from '@prisma/client';
import { serializeDecimals, toMoney } from '../utils/currency';

const basePrisma = new PrismaClient();

/**
 * Currency columns are stored as Prisma Decimal for precision. The extensions below
 * expose them to the application as plain JS numbers (both at runtime and in the
 * TypeScript result types) while preserving exact arithmetic in the database.
 */
export const prisma = basePrisma.$extends({
  query: {
    $allModels: {
      async $allOperations({ args, query }) {
        const result = await query(args);
        return serializeDecimals(result);
      },
    },
  },
  result: {
    product: {
      purchasePrice: { needs: { purchasePrice: true }, compute: (p) => toMoney(p.purchasePrice) },
      sellingPrice: { needs: { sellingPrice: true }, compute: (p) => toMoney(p.sellingPrice) },
    },
    order: {
      subtotal: { needs: { subtotal: true }, compute: (o) => toMoney(o.subtotal) },
      discountAmount: { needs: { discountAmount: true }, compute: (o) => toMoney(o.discountAmount) },
      taxAmount: { needs: { taxAmount: true }, compute: (o) => toMoney(o.taxAmount) },
      totalAmount: { needs: { totalAmount: true }, compute: (o) => toMoney(o.totalAmount) },
    },
    orderItem: {
      unitPrice: { needs: { unitPrice: true }, compute: (i) => toMoney(i.unitPrice) },
      costPrice: { needs: { costPrice: true }, compute: (i) => toMoney(i.costPrice) },
      subtotal: { needs: { subtotal: true }, compute: (i) => toMoney(i.subtotal) },
    },
    payment: {
      amount: { needs: { amount: true }, compute: (p) => toMoney(p.amount) },
    },
    customer: {
      totalSpending: { needs: { totalSpending: true }, compute: (c) => toMoney(c.totalSpending) },
    },
  },
});

export default prisma;
