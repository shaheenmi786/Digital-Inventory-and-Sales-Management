import { Router, Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import multer from 'multer';
import { prisma } from '../prisma/client';
import { authenticate, AuthenticatedRequest } from '../middlewares/auth';
import { EmailDeliveryError, sendBusinessVerificationEmail, sendVerificationEmail, sendPasswordResetEmail } from '../email';
import { getJwtSecret } from '../config/env';
import { validateBody } from '../middlewares/validate';
import {
  registerOwnerSchema,
  registerCustomerSchema,
  resendVerificationSchema,
  verifyEmailSchema,
  loginSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
} from '../validators/schemas';

const router = Router();
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';

const ownerDocumentUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, callback) => {
    const extension = file.originalname.toLowerCase().slice(file.originalname.lastIndexOf('.'));
    const supported =
      (file.mimetype === 'application/pdf' && extension === '.pdf') ||
      (file.mimetype === 'image/jpeg' && (extension === '.jpg' || extension === '.jpeg')) ||
      (file.mimetype === 'image/png' && extension === '.png');
    if (supported) {
      callback(null, true);
      return;
    }

    const error = new Error('Upload a PDF, JPEG, or PNG business verification document.') as Error & { statusCode: number };
    error.statusCode = 400;
    callback(error);
  },
}).single('verificationDocument');

const handleOwnerDocumentUpload = (req: Request, res: Response, next: NextFunction) => {
  ownerDocumentUpload(req, res, (error) => {
    if (!error) {
      next();
      return;
    }

    if (error instanceof multer.MulterError) {
      const message = error.code === 'LIMIT_FILE_SIZE'
        ? 'The verification document must be 10 MB or smaller.'
        : 'Upload one business verification document.';
      res.status(400).json({ success: false, message });
      return;
    }

    const statusCode = typeof error.statusCode === 'number' ? error.statusCode : 400;
    res.status(statusCode).json({ success: false, message: error.message });
  });
};

const isValidBusinessDocument = (file: Express.Multer.File) => {
  if (file.mimetype === 'application/pdf') {
    return file.buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  if (file.mimetype === 'image/png') {
    return file.buffer.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  }
  if (file.mimetype === 'image/jpeg') {
    return file.buffer[0] === 0xff && file.buffer[1] === 0xd8 && file.buffer[2] === 0xff;
  }
  return false;
};

const generateToken = (userId: string, email: string) => {
  return jwt.sign({ id: userId, email }, getJwtSecret(), { expiresIn: '7d' as any });
};

const sendCustomerVerificationEmail = async (user: { id: string; email: string; name: string }) => {
  const token = jwt.sign(
    { id: user.id, email: user.email, purpose: 'email-verification' },
    getJwtSecret(),
    { expiresIn: '24h' },
  );
  const verificationUrl = new URL('/verify-email', process.env.FRONTEND_URL || 'http://localhost:3000');
  verificationUrl.searchParams.set('token', token);
  await sendVerificationEmail(user.email, user.name, verificationUrl.toString());
};

const isStrongPassword = (password: string) =>
  password.length >= 12 &&
  /[a-z]/.test(password) &&
  /[A-Z]/.test(password) &&
  /\d/.test(password) &&
  /[^A-Za-z0-9]/.test(password);

const sendTokenResponse = (res: Response, user: any, business?: any) => {
  const token = generateToken(user.id, user.email);

  res.cookie('jwt', token, {
    httpOnly: true,
    secure: process.env.COOKIE_SECURE === 'true' || Boolean(process.env.VERCEL),
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });

  const safeUser = {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    phone: user.phone,
    businessId: business?.id || user.businessId || (user.ownedBusinesses && user.ownedBusinesses[0]?.id),
    businessName: business?.name || (user.ownedBusinesses && user.ownedBusinesses[0]?.name),
    isEmailVerified: user.isEmailVerified,
    ownedBusinesses: user.ownedBusinesses || [],
  };

  return res.status(200).json({
    success: true,
    data: {
      user: safeUser,
      token,
      business,
    },
  });
};

// POST /api/auth/register (Owner + Kirana Store setup)
router.post('/register', handleOwnerDocumentUpload, validateBody(registerOwnerSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { email, password, phone, businessName, businessType, location, category, description } = req.body;
    const name = typeof (req.body.name || req.body.ownerName) === 'string'
      ? (req.body.name || req.body.ownerName).trim()
      : '';
    const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const normalizedBusinessName = typeof businessName === 'string' ? businessName.trim() : '';
    const normalizedPhone = typeof phone === 'string' ? phone.trim() : '';
    const normalizedLocation = typeof location === 'string' ? location.trim() : '';

    if (!normalizedEmail || typeof password !== 'string' || !name || !normalizedBusinessName || !normalizedPhone || !normalizedLocation) {
      res.status(400).json({ success: false, message: 'Owner name, business name, business email, phone, address, and password are required.' });
      return;
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      res.status(400).json({ success: false, message: 'Enter a valid business email address.' });
      return;
    }

    if (
      password.length < 8 ||
      !/[A-Z]/.test(password) ||
      !/[0-9]/.test(password) ||
      !/[^a-zA-Z0-9]/.test(password)
    ) {
      res.status(400).json({
        success: false,
        message: 'Password must be at least 8 characters and include an uppercase letter, a number, and a symbol.',
      });
      return;
    }

    if (!req.file || !isValidBusinessDocument(req.file)) {
      res.status(400).json({ success: false, message: 'Upload a valid PDF, JPEG, or PNG business verification document.' });
      return;
    }

    const existingUser = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (existingUser) {
      res.status(400).json({ success: false, message: 'Email address already registered.' });
      return;
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const storeName = normalizedBusinessName;
    const documentName = req.file.originalname.replace(/\\/g, '/').split('/').pop()!.slice(0, 255);

    const registration = await prisma.$transaction(async (transaction) => {
      const user = await transaction.user.create({
        data: {
          name,
          email: normalizedEmail,
          password: hashedPassword,
          phone: normalizedPhone,
          role: 'OWNER',
          isEmailVerified: true,
        },
      });

      const business = await transaction.business.create({
        data: {
          ownerId: user.id,
          name: storeName,
          email: normalizedEmail,
          phone: normalizedPhone,
          location: normalizedLocation,
          category: category || 'Kirana & General Stores',
          businessType: businessType || 'Retail',
          description: typeof description === 'string' ? description : undefined,
          currency: 'INR',
          lowStockThreshold: 10,
          taxRate: 5.0,
          verificationStatus: 'PENDING_REVIEW',
          verificationDocumentName: documentName,
          verificationSubmittedAt: new Date(),
        },
      });

      await transaction.user.update({
        where: { id: user.id },
        data: { businessId: business.id },
      });

      const defaultCategories = [
        { name: 'Staples & Grains', description: 'Rice, Dal, Atta, Ragi and whole pulses', icon: '🌾' },
        { name: 'Oils & Dairy', description: 'Pure Nandini ghee, cooking oils, butter and milk products', icon: '🧈' },
        { name: 'Spices & Masalas', description: 'Authentic Karnataka powders, whole spices, sambar mix', icon: '🌶️' },
        { name: 'Beverages', description: 'Filter coffee powders, premium teas and healthy drinks', icon: '☕' },
        { name: 'Personal Care', description: 'Mysore Sandal soaps, dental care and grooming essentials', icon: '🧼' },
      ];

      for (const defaultCategory of defaultCategories) {
        await transaction.category.create({
          data: { businessId: business.id, ...defaultCategory },
        });
      }

      const userWithBusinesses = await transaction.user.findUnique({
        where: { id: user.id },
        include: { ownedBusinesses: true },
      });
      if (!userWithBusinesses) {
        throw new Error('Owner account was not available after registration.');
      }

      try {
        await sendBusinessVerificationEmail({
          ownerName: name,
          businessId: business.id,
          businessName: business.name,
          businessEmail: normalizedEmail,
          businessPhone: normalizedPhone,
          businessLocation: normalizedLocation,
          document: req.file!,
        });
      } catch (emailErr) {
        if (emailErr instanceof EmailDeliveryError && process.env.NODE_ENV !== 'production') {
          console.warn('⚠️ Owner business verification email skipped in non-production:', emailErr.message);
        } else {
          throw emailErr;
        }
      }

      return { user: userWithBusinesses, business };
    }, { maxWait: 10000, timeout: 30000 });

    sendTokenResponse(res, registration.user, registration.business);
  } catch (error) {
    if (error instanceof EmailDeliveryError) {
      console.error('Business verification email delivery failed.', error.originalError || error.message);
      res.status(503).json({ success: false, message: error.message });
      return;
    }
    next(error);
  }
});

// POST /api/auth/register-customer
router.post('/register-customer', validateBody(registerCustomerSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { name, email, password, phone, address } = req.body;
    const customerName = typeof name === 'string' ? name.trim() : '';
    const customerEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';

    if (!customerEmail || typeof password !== 'string' || !customerName) {
      res.status(400).json({ success: false, message: 'Name, email, and password are required.' });
      return;
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
      res.status(400).json({ success: false, message: 'Enter a valid email address.' });
      return;
    }

    if (!isStrongPassword(password)) {
      res.status(400).json({
        success: false,
        message: 'Password must be at least 12 characters and include uppercase and lowercase letters, a number, and a symbol.',
      });
      return;
    }

    const existingUser = await prisma.user.findUnique({ where: { email: customerEmail } });
    if (existingUser) {
      res.status(400).json({ success: false, message: 'Email address already registered.' });
      return;
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const user = await prisma.user.create({
      data: {
        name: customerName,
        email: customerEmail,
        password: hashedPassword,
        phone: phone || undefined,
        role: 'CUSTOMER',
        isEmailVerified: false,
      },
    });

    // Connect any pre-existing Customer records with matching phone or email to this newly registered customer
    if (phone || customerEmail) {
      await prisma.customer.updateMany({
        where: {
          userId: null,
          OR: [
            ...(phone ? [{ phone: phone.trim() }] : []),
            { email: customerEmail },
          ],
        },
        data: { userId: user.id },
      }).catch(() => {});
    }

    // Only link customer record if a specific, valid businessId was provided (no blind firstBusiness auto-linking)
    if (req.body.businessId && typeof req.body.businessId === 'string') {
      const targetBusiness = await prisma.business.findUnique({
        where: { id: req.body.businessId.trim() },
      });
      if (targetBusiness) {
        const existingCust = await prisma.customer.findFirst({
          where: {
            businessId: targetBusiness.id,
            OR: [
              { userId: user.id },
              ...(phone ? [{ phone: phone.trim() }] : []),
              { email: customerEmail },
            ],
          },
        });
        if (existingCust) {
          await prisma.customer.update({
            where: { id: existingCust.id },
            data: { userId: user.id },
          });
        } else {
          await prisma.customer.create({
            data: {
              businessId: targetBusiness.id,
              userId: user.id,
              name: user.name,
              phone: phone || '+91 99000 00000',
              email: user.email,
              address: address || undefined,
            },
          });
        }
      }
    }

    try {
      await sendCustomerVerificationEmail(user);
    } catch (error) {
      console.warn('⚠️ Customer email verification delivery notice:', error instanceof Error ? error.message : error);
      if (process.env.NODE_ENV === 'production') {
        res.status(503).json({
          success: false,
          message: 'Account created, but the verification email could not be sent. Please retry sending the verification email.',
        });
        return;
      }
    }

    res.status(201).json({
      success: true,
      message: 'Account created. Check your email for a verification link before signing in.',
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/auth/resend-verification
router.post('/resend-verification', validateBody(resendVerificationSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!email) {
      res.status(400).json({ success: false, message: 'Email address is required.' });
      return;
    }

    const user = await prisma.user.findFirst({
      where: { email, role: 'CUSTOMER', isEmailVerified: false },
      select: { id: true, email: true, name: true },
    });

    if (user) {
      try {
        await sendCustomerVerificationEmail(user);
      } catch (error) {
        console.error('Failed to resend customer email verification message.', error);
        res.status(503).json({
          success: false,
          message: 'The verification email could not be sent. Check the SMTP settings and try again.',
        });
        return;
      }
    }

    res.json({
      success: true,
      message: 'If an unverified customer account exists for that email, a verification link has been sent.',
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/auth/verify-email
router.post('/verify-email', validateBody(verifyEmailSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { token } = req.body;
    if (typeof token !== 'string' || !token) {
      res.status(400).json({ success: false, message: 'Verification token is required.' });
      return;
    }

    let decoded: string | jwt.JwtPayload;
    try {
      decoded = jwt.verify(token, getJwtSecret());
    } catch {
      res.status(400).json({ success: false, message: 'This verification link is invalid or has expired.' });
      return;
    }

    if (
      typeof decoded === 'string' ||
      decoded.purpose !== 'email-verification' ||
      typeof decoded.id !== 'string' ||
      typeof decoded.email !== 'string'
    ) {
      res.status(400).json({ success: false, message: 'This verification link is invalid or has expired.' });
      return;
    }

    const user = await prisma.user.findUnique({ where: { id: decoded.id } });
    if (!user || user.role !== 'CUSTOMER' || user.email !== decoded.email) {
      res.status(400).json({ success: false, message: 'This verification link is invalid or has expired.' });
      return;
    }

    if (!user.isEmailVerified) {
      await prisma.user.update({
        where: { id: user.id },
        data: { isEmailVerified: true },
      });
    }

    res.json({ success: true, message: 'Email verified. You can now sign in.' });
  } catch (error) {
    next(error);
  }
});

// POST /api/auth/login
router.post('/login', validateBody(loginSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { identifier, email, password, role: requestedRole } = req.body;
    const loginIdentifier = typeof identifier === 'string'
      ? identifier.trim()
      : typeof email === 'string'
        ? email.trim()
        : '';

    if (!loginIdentifier || typeof password !== 'string' || !password) {
      res.status(400).json({ success: false, message: 'ID or email/mobile number and password are required.' });
      return;
    }

    if (requestedRole !== undefined && !['OWNER', 'STAFF', 'CUSTOMER'].includes(requestedRole)) {
      res.status(400).json({ success: false, message: 'Invalid account role.' });
      return;
    }

    let ownerBusiness = null;
    let user = null;

    const isEmail = loginIdentifier.includes('@');
    const normalizedIdentifier = isEmail ? loginIdentifier.toLowerCase() : loginIdentifier;
    const digitsOnly = loginIdentifier.replace(/\D/g, '');
    const tenDigits = digitsOnly.length >= 10 ? digitsOnly.slice(-10) : digitsOnly;
    const p5 = tenDigits.length === 10 ? `${tenDigits.slice(0, 5)} ${tenDigits.slice(5)}` : '';
    const phoneCandidates = [
      loginIdentifier,
      ...(digitsOnly ? [digitsOnly] : []),
      ...(tenDigits ? [tenDigits] : []),
      ...(p5 ? [p5, `+91 ${p5}`, `+91${p5}`, `+91 ${tenDigits}`, `+91${tenDigits}`] : []),
    ];

    if (requestedRole === 'OWNER') {
      // 1. Try finding User directly by email, phone, or id (with role OWNER)
      user = await prisma.user.findFirst({
        where: {
          role: 'OWNER',
          OR: isEmail
            ? [{ email: normalizedIdentifier }]
            : [
                { id: loginIdentifier },
                ...phoneCandidates.map((p) => ({ phone: p })),
              ],
        },
        include: { ownedBusinesses: true },
      });

      // 1b. Fallback: normalize digits check on owner users
      if (!user && tenDigits.length === 10) {
        const candidateUsers = await prisma.user.findMany({
          where: { role: 'OWNER', phone: { not: null } },
          include: { ownedBusinesses: true },
        });
        user = candidateUsers.find((u) => u.phone && u.phone.replace(/\D/g, '').endsWith(tenDigits)) || null;
      }

      // 2. If not found by user, try finding by Business record (business.id, business email, or business phone)
      if (!user) {
        ownerBusiness = await prisma.business.findFirst({
          where: {
            OR: isEmail
              ? [{ email: normalizedIdentifier }]
              : [
                  { id: loginIdentifier },
                  ...phoneCandidates.map((p) => ({ phone: p })),
                ],
          },
        });

        // 2b. Fallback: normalize digits check on businesses
        if (!ownerBusiness && tenDigits.length === 10) {
          const candidateBusinesses = await prisma.business.findMany({
            where: { phone: { not: '' } },
          });
          ownerBusiness = candidateBusinesses.find((b) => b.phone && b.phone.replace(/\D/g, '').endsWith(tenDigits)) || null;
        }

        if (ownerBusiness) {
          user = await prisma.user.findUnique({
            where: { id: ownerBusiness.ownerId },
            include: { ownedBusinesses: true },
          });
        }
      }
    } else if (requestedRole === 'STAFF') {
      // Find Staff user by email, phone, or id (with role STAFF)
      user = await prisma.user.findFirst({
        where: {
          role: 'STAFF',
          OR: isEmail
            ? [{ email: normalizedIdentifier }]
            : [
                { id: loginIdentifier },
                ...phoneCandidates.map((p) => ({ phone: p })),
              ],
        },
        include: { ownedBusinesses: true },
      });

      // Fallback: normalize digits check on staff users
      if (!user && tenDigits.length === 10) {
        const candidateStaff = await prisma.user.findMany({
          where: { role: 'STAFF', phone: { not: null } },
          include: { ownedBusinesses: true },
        });
        user = candidateStaff.find((u) => u.phone && u.phone.replace(/\D/g, '').endsWith(tenDigits)) || null;
      }
    } else if (requestedRole === 'CUSTOMER') {
      // Find Customer user by email, phone, or id (with role CUSTOMER)
      user = await prisma.user.findFirst({
        where: {
          role: 'CUSTOMER',
          OR: isEmail
            ? [{ email: normalizedIdentifier }]
            : [
                { id: loginIdentifier },
                ...phoneCandidates.map((p) => ({ phone: p })),
              ],
        },
        include: { ownedBusinesses: true },
      });

      if (!user && tenDigits.length === 10) {
        const candidateCust = await prisma.user.findMany({
          where: { role: 'CUSTOMER', phone: { not: null } },
          include: { ownedBusinesses: true },
        });
        user = candidateCust.find((u) => u.phone && u.phone.replace(/\D/g, '').endsWith(tenDigits)) || null;
      }
    } else {
      // No role specified: search across all roles by email, phone, or id
      user = await prisma.user.findFirst({
        where: {
          OR: isEmail
            ? [{ email: normalizedIdentifier }]
            : [
                { id: loginIdentifier },
                ...phoneCandidates.map((p) => ({ phone: p })),
              ],
        },
        include: { ownedBusinesses: true },
      });

      if (!user && tenDigits.length === 10) {
        const candidateAll = await prisma.user.findMany({
          where: { phone: { not: null } },
          include: { ownedBusinesses: true },
        });
        user = candidateAll.find((u) => u.phone && u.phone.replace(/\D/g, '').endsWith(tenDigits)) || null;
      }

      if (!user) {
        ownerBusiness = await prisma.business.findFirst({
          where: {
            OR: isEmail
              ? [{ email: normalizedIdentifier }]
              : [
                  { id: loginIdentifier },
                  ...phoneCandidates.map((p) => ({ phone: p })),
                ],
          },
        });

        if (!ownerBusiness && tenDigits.length === 10) {
          const candidateBusinesses = await prisma.business.findMany({
            where: { phone: { not: '' } },
          });
          ownerBusiness = candidateBusinesses.find((b) => b.phone && b.phone.replace(/\D/g, '').endsWith(tenDigits)) || null;
        }

        if (ownerBusiness) {
          user = await prisma.user.findUnique({
            where: { id: ownerBusiness.ownerId },
            include: { ownedBusinesses: true },
          });
        }
      }
    }

    if (!user) {
      res.status(401).json({ success: false, message: 'Invalid email/mobile number or password.' });
      return;
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch || (requestedRole !== undefined && requestedRole !== user.role)) {
      res.status(401).json({ success: false, message: 'Invalid email/mobile number or password.' });
      return;
    }

    if (user.role === 'CUSTOMER' && !user.isEmailVerified) {
      res.status(403).json({ success: false, message: 'Please verify your email before signing in.' });
      return;
    }

    let business = ownerBusiness;
    if (!business && user.ownedBusinesses && user.ownedBusinesses.length > 0) {
      business = user.ownedBusinesses[0];
    } else if (!business && user.businessId) {
      business = await prisma.business.findUnique({ where: { id: user.businessId } });
    } else if (!business && user.role === 'CUSTOMER') {
      const customerRecord = await prisma.customer.findFirst({
        where: {
          OR: [
            { userId: user.id },
            ...(user.phone ? [{ phone: user.phone.trim() }] : []),
            { email: user.email },
          ],
        },
        include: { business: true },
      });
      if (customerRecord) {
        business = customerRecord.business;
        if (!customerRecord.userId) {
          await prisma.customer.update({
            where: { id: customerRecord.id },
            data: { userId: user.id },
          }).catch(() => {});
        }
      }
    }

    sendTokenResponse(res, user, business);
  } catch (error) {
    next(error);
  }
});

// GET /api/auth/me
router.get('/me', authenticate, async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.id },
      include: {
        ownedBusinesses: true,
        business: true,
      },
    });

    if (!user) {
      res.status(404).json({ success: false, message: 'User not found' });
      return;
    }

    let businessId = req.businessId || user.businessId || user.ownedBusinesses[0]?.id;
    let businessName = user.business?.name || user.ownedBusinesses[0]?.name;

    if (!businessId && user.role === 'CUSTOMER') {
      const cust = await prisma.customer.findFirst({
        where: {
          OR: [
            { userId: user.id },
            ...(user.phone ? [{ phone: user.phone.trim() }] : []),
            { email: user.email },
          ],
        },
        include: { business: true },
      });
      if (cust) {
        businessId = cust.businessId;
        businessName = cust.business?.name;
      }
    }

    res.json({
      success: true,
      data: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        phone: user.phone,
        businessId,
        businessName,
        isEmailVerified: user.isEmailVerified,
        ownedBusinesses: user.ownedBusinesses,
      },
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/auth/logout
router.post('/logout', (req: Request, res: Response) => {
  res.clearCookie('jwt');
  res.clearCookie('token');
  res.json({ success: true, message: 'Logged out successfully.' });
});

// POST /api/auth/forgot-password
router.post('/forgot-password', validateBody(forgotPasswordSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { email } = req.body;
    if (!email || typeof email !== 'string') {
      res.status(400).json({ success: false, message: 'Email is required' });
      return;
    }

    const normalizedEmail = email.trim().toLowerCase();
    const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (!user) {
      // Don't leak user existence in production (anti-enumeration)
      res.json({
        success: true,
        message: 'If that email exists, password reset instructions have been sent.',
      });
      return;
    }

    const resetToken = jwt.sign({ id: user.id }, getJwtSecret(), { expiresIn: '1h' });
    await prisma.user.update({
      where: { id: user.id },
      data: {
        resetToken,
        resetTokenExpiry: new Date(Date.now() + 3600000),
      },
    });

    const resetUrl = new URL('/reset-password', process.env.FRONTEND_URL || 'http://localhost:3000');
    resetUrl.searchParams.set('token', resetToken);

    try {
      await sendPasswordResetEmail(user.email, user.name, resetUrl.toString());
    } catch (emailErr) {
      console.warn('⚠️ Password reset email delivery note:', emailErr instanceof Error ? emailErr.message : emailErr);
      if (process.env.NODE_ENV !== 'production') {
        console.log(`[DEV ONLY] Password reset URL for ${user.email}: ${resetUrl.toString()}`);
      }
    }

    res.json({
      success: true,
      message: 'If that email exists, password reset instructions have been sent.',
    });
  } catch (error) {
    next(error);
  }
});

// POST /api/auth/reset-password
router.post('/reset-password', validateBody(resetPasswordSchema), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { token, password } = req.body;
    if (!token || !password) {
      res.status(400).json({ success: false, message: 'Token and new password are required' });
      return;
    }

    let decoded: any;
    try {
      decoded = jwt.verify(token, getJwtSecret());
    } catch {
      res.status(400).json({ success: false, message: 'Invalid or expired reset token.' });
      return;
    }

    const user = await prisma.user.findFirst({
      where: {
        id: decoded.id,
        resetToken: token,
        resetTokenExpiry: { gt: new Date() },
      },
    });

    if (!user) {
      res.status(400).json({ success: false, message: 'Invalid or already used token.' });
      return;
    }

    if (user.role === 'CUSTOMER' && (typeof password !== 'string' || !isStrongPassword(password))) {
      res.status(400).json({
        success: false,
        message: 'Password must be at least 12 characters and include uppercase and lowercase letters, a number, and a symbol.',
      });
      return;
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    await prisma.user.update({
      where: { id: user.id },
      data: {
        password: hashedPassword,
        resetToken: null,
        resetTokenExpiry: null,
      },
    });

    res.json({ success: true, message: 'Password has been reset successfully. Please log in.' });
  } catch (error) {
    next(error);
  }
});

export default router;
