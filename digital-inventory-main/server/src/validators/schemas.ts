import { z } from 'zod';

const optionalTrimmedString = z.preprocess(
  (val) => (typeof val === 'string' ? val.trim() || undefined : val === null ? undefined : val),
  z.string().optional()
);

const nonNegativeNumber = (label: string) =>
  z.preprocess(
    (val) => {
      if (typeof val === 'number') return val;
      if (typeof val === 'string' && val.trim() !== '') return Number(val);
      return val;
    },
    z
      .number({ message: `${label} must be a valid number.` })
      .refine((n) => Number.isFinite(n) && n >= 0, `${label} must be a non-negative number.`)
  );

const positiveNumber = (label: string) =>
  z.preprocess(
    (val) => {
      if (typeof val === 'number') return val;
      if (typeof val === 'string' && val.trim() !== '') return Number(val);
      return val;
    },
    z
      .number({ message: `${label} must be a valid number.` })
      .refine((n) => Number.isFinite(n) && n > 0, `${label} must be greater than zero.`)
  );

const finiteNumber = (label: string) =>
  z.preprocess(
    (val) => {
      if (typeof val === 'number') return val;
      if (typeof val === 'string' && val.trim() !== '') return Number(val);
      return val;
    },
    z
      .number({ message: `${label} must be a valid number.` })
      .refine((n) => Number.isFinite(n), `${label} must be a valid number.`)
  );

// Auth schemas
export const loginSchema = z
  .object({
    identifier: z.string().optional(),
    email: z.string().optional(),
    password: z.string({ message: 'ID or email/mobile number and password are required.' }).min(1, 'ID or email/mobile number and password are required.'),
    role: z.enum(['OWNER', 'STAFF', 'CUSTOMER'], { message: 'Invalid account role.' }).optional(),
  })
  .refine(
    (data) => Boolean((data.identifier && data.identifier.trim()) || (data.email && data.email.trim())),
    { message: 'ID or email/mobile number and password are required.', path: ['identifier'] }
  );

export const registerCustomerSchema = z.object({
  name: z.string({ message: 'Name, email, and password are required.' }).trim().min(1, 'Name, email, and password are required.'),
  email: z.string({ message: 'Name, email, and password are required.' }).trim().email('Enter a valid email address.'),
  password: z.string({ message: 'Name, email, and password are required.' }).min(1, 'Name, email, and password are required.'),
  phone: optionalTrimmedString,
  address: optionalTrimmedString,
  businessId: optionalTrimmedString,
});

export const registerOwnerSchema = z.object({
  name: z.string().optional(),
  ownerName: z.string().optional(),
  businessName: z.string({ message: 'Owner name, business name, business email, phone, address, and password are required.' }).trim().min(1, 'Owner name, business name, business email, phone, address, and password are required.'),
  email: z.string({ message: 'Owner name, business name, business email, phone, address, and password are required.' }).trim().email('Enter a valid business email address.'),
  phone: z.string({ message: 'Owner name, business name, business email, phone, address, and password are required.' }).trim().min(1, 'Owner name, business name, business email, phone, address, and password are required.'),
  location: z.string({ message: 'Owner name, business name, business email, phone, address, and password are required.' }).trim().min(1, 'Owner name, business name, business email, phone, address, and password are required.'),
  password: z.string({ message: 'Owner name, business name, business email, phone, address, and password are required.' }).min(1, 'Owner name, business name, business email, phone, address, and password are required.'),
  category: optionalTrimmedString,
  businessType: optionalTrimmedString,
  description: z.string().optional(),
}).refine(
  (d) => Boolean((d.name && d.name.trim()) || (d.ownerName && d.ownerName.trim())),
  { message: 'Owner name, business name, business email, phone, address, and password are required.', path: ['name'] }
);

export const resendVerificationSchema = z.object({
  email: z.string({ message: 'Email address is required.' }).trim().min(1, 'Email address is required.'),
});

export const verifyEmailSchema = z.object({
  token: z.string({ message: 'Verification token is required.' }).min(1, 'Verification token is required.'),
});

export const forgotPasswordSchema = z.object({
  email: z.string({ message: 'Email is required' }).trim().min(1, 'Email is required'),
});

export const resetPasswordSchema = z.object({
  token: z.string({ message: 'Token and new password are required' }).min(1, 'Token and new password are required'),
  password: z.string({ message: 'Token and new password are required' }).min(1, 'Token and new password are required'),
});

// Product schemas
export const createProductSchema = z.object({
  name: z.string({ message: 'Product name, selling price, and quantity are required.' }).trim().min(1, 'Product name, selling price, and quantity are required.'),
  nameKn: z.string().optional().nullable(),
  brand: z.string().optional().nullable(),
  barcode: z.string().optional().nullable(),
  categoryName: z.string().optional().nullable(),
  groceryType: z.string().optional().nullable(),
  unitType: z.string().optional().nullable(),
  isLooseItem: z.boolean().optional(),
  supplier: z.string().optional().nullable(),
  description: z.string().optional().nullable(),
  imageUrl: z.string().optional().nullable(),
  purchasePrice: z.preprocess(
    (v) => (v === undefined || v === null || v === '' ? 0 : v),
    nonNegativeNumber('Purchase price')
  ),
  sellingPrice: nonNegativeNumber('Selling price'),
  quantity: nonNegativeNumber('Quantity'),
  reorderLevel: z.preprocess(
    (v) => (v === undefined || v === null || v === '' ? 10 : v),
    nonNegativeNumber('Reorder level')
  ),
});

export const updateProductSchema = z.object({
  name: z.string().trim().min(1, 'Product name cannot be empty.').optional(),
  nameKn: z.string().optional().nullable(),
  brand: z.string().optional().nullable(),
  barcode: z.string().optional().nullable(),
  categoryName: z.string().optional().nullable(),
  groceryType: z.string().optional().nullable(),
  unitType: z.string().optional().nullable(),
  isLooseItem: z.boolean().optional(),
  supplier: z.string().optional().nullable(),
  description: z.string().optional().nullable(),
  imageUrl: z.string().optional().nullable(),
  purchasePrice: nonNegativeNumber('Purchase price').optional(),
  sellingPrice: nonNegativeNumber('Selling price').optional(),
  quantity: nonNegativeNumber('Quantity').optional(),
  reorderLevel: nonNegativeNumber('Reorder level').optional(),
});

// Inventory schemas
export const stockInSchema = z.object({
  productId: z.string({ message: 'Product ID and quantity are required.' }).min(1, 'Product ID and quantity are required.'),
  quantity: positiveNumber('Stock-in quantity'),
  costPrice: z.preprocess(
    (v) => (v === undefined || v === null || v === '' ? undefined : v),
    nonNegativeNumber('Cost price').optional()
  ),
  notes: z.string().optional(),
});

export const adjustInventorySchema = z
  .object({
    productId: z.string({ message: 'Product ID and delta are required.' }).min(1, 'Product ID and delta are required.'),
    delta: finiteNumber('Delta').optional(),
    quantityDelta: finiteNumber('Delta').optional(),
    reason: z.string().optional(),
  })
  .refine(
    (data) => data.delta !== undefined || data.quantityDelta !== undefined,
    { message: 'Product ID and delta are required.', path: ['delta'] }
  )
  .refine(
    (data) => {
      const change = data.delta ?? data.quantityDelta;
      return change !== undefined && change !== 0;
    },
    { message: 'Delta must be a non-zero number.', path: ['delta'] }
  );

// Order schemas
export const createOrderSchema = z.object({
  customerId: z.string().optional().nullable(),
  customerName: z.string().optional(),
  customerPhone: z.string().optional().nullable(),
  customerAddress: z.string().optional().nullable(),
  items: z
    .array(
      z.object({
        productId: z.string({ message: 'Valid product ID is required for each item.' }).min(1, 'Valid product ID is required for each item.'),
        quantity: finiteNumber('Item quantity'),
        unitPrice: z.any().optional(),
      }),
      { message: 'Order must contain at least one item.' }
    )
    .min(1, 'Order must contain at least one item.'),
  discountAmount: z.preprocess(
    (v) => (v === undefined || v === null || v === '' ? 0 : v),
    nonNegativeNumber('Discount amount')
  ),
  offerId: z.string().optional().nullable(),
  paymentMethod: z.enum(['CASH', 'UPI', 'CARD', 'OTHER']).optional(),
  deliveryDeadline: z.string().optional().nullable(),
  deliveryAddress: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
});

export const updateOrderStatusSchema = z.object({
  status: z.enum(
    ['PENDING', 'CONFIRMED', 'PROCESSING', 'READY_FOR_DELIVERY', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'RETURNED'],
    { message: 'Invalid status. Must be one of: PENDING, CONFIRMED, PROCESSING, READY_FOR_DELIVERY, SHIPPED, DELIVERED, CANCELLED, RETURNED' }
  ),
});

// Category schemas
export const createCategorySchema = z.object({
  name: z.string({ message: 'Category name is required.' }).trim().min(1, 'Category name is required.'),
  nameKn: z.string().optional().nullable(),
  description: z.string().optional().nullable(),
  icon: z.string().optional().nullable(),
});

export const updateCategorySchema = z.object({
  name: z.string().trim().min(1, 'Category name cannot be empty.').optional(),
  nameKn: z.string().optional().nullable(),
  description: z.string().optional().nullable(),
  icon: z.string().optional().nullable(),
});

// Customer schemas
export const createCustomerSchema = z.object({
  name: z.string({ message: 'Customer name and phone number are required.' }).trim().min(1, 'Customer name and phone number are required.'),
  phone: z.string({ message: 'Customer name and phone number are required.' }).trim().min(1, 'Customer name and phone number are required.'),
  email: z.string().optional().nullable(),
  address: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
});

export const updateCustomerSchema = z.object({
  name: z.string().trim().min(1, 'Customer name cannot be empty.').optional(),
  phone: z.string().trim().min(1, 'Customer phone number cannot be empty.').optional(),
  email: z.string().optional().nullable(),
  address: z.string().optional().nullable(),
  notes: z.string().optional().nullable(),
});

// Offer schemas
export const createOfferSchema = z.object({
  title: z.string({ message: 'Title, discount value, and end date are required.' }).trim().min(1, 'Title, discount value, and end date are required.'),
  description: z.string().optional().nullable(),
  discountType: z.enum(['PERCENTAGE', 'FIXED_AMOUNT'], { message: 'Discount type must be PERCENTAGE or FIXED_AMOUNT.' }).default('PERCENTAGE'),
  discountValue: nonNegativeNumber('Discount value'),
  startDate: z.string().optional(),
  endDate: z.string({ message: 'Title, discount value, and end date are required.' }).min(1, 'Title, discount value, and end date are required.'),
  eligibleCategories: z.array(z.string()).optional().default([]),
  eligibleProducts: z.array(z.string()).optional().default([]),
});

export const updateOfferSchema = z.object({
  title: z.string().trim().min(1, 'Offer title cannot be empty.').optional(),
  description: z.string().optional().nullable(),
  discountType: z.enum(['PERCENTAGE', 'FIXED_AMOUNT'], { message: 'Discount type must be PERCENTAGE or FIXED_AMOUNT.' }).optional(),
  discountValue: nonNegativeNumber('Discount value').optional(),
  startDate: z.string().optional(),
  endDate: z.string().optional(),
  eligibleCategories: z.array(z.string()).optional(),
  eligibleProducts: z.array(z.string()).optional(),
  isActive: z.boolean().optional(),
});

// Business schemas
export const updateBusinessSchema = z.object({
  name: z.string().trim().min(1).optional(),
  email: z.string().trim().email('Enter a valid email address.').optional(),
  phone: z.string().trim().min(1).optional(),
  location: z.string().trim().min(1).optional(),
  category: z.string().optional(),
  businessType: z.string().optional(),
  logoUrl: z.string().optional().nullable(),
  description: z.string().optional().nullable(),
  currency: z.string().optional(),
  lowStockThreshold: nonNegativeNumber('Low-stock threshold').optional(),
  taxRate: nonNegativeNumber('Tax rate')
    .refine((n) => n <= 100, 'Tax rate must be between 0 and 100.')
    .optional(),
});

export const createStaffSchema = z.object({
  name: z.string({ message: 'Name, email, and password are required for staff members.' }).trim().min(1, 'Name, email, and password are required for staff members.'),
  email: z.string({ message: 'Name, email, and password are required for staff members.' }).trim().email('Enter a valid email address.'),
  password: z.string({ message: 'Name, email, and password are required for staff members.' }).min(1, 'Name, email, and password are required for staff members.'),
  phone: z.string().optional().nullable(),
  role: z.enum(['OWNER', 'STAFF']).optional(),
});
