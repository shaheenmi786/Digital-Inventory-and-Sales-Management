import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { prisma } from '../prisma/client';
import { getJwtSecret } from '../config/env';

export interface AuthenticatedUser {
  id: string;
  email: string;
  name: string;
  role: 'OWNER' | 'STAFF' | 'CUSTOMER';
  phone?: string | null;
  businessId?: string;
  isEmailVerified: boolean;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
  businessId?: string;
}

export const authenticate = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    let token = req.cookies?.jwt || req.cookies?.token;

    if (!token && req.headers.authorization?.startsWith('Bearer ')) {
      token = req.headers.authorization.split(' ')[1];
    }

    if (!token && typeof req.query?.token === 'string') {
      token = req.query.token;
    }

    if (!token) {
      res.status(401).json({ success: false, message: 'Authentication required. Please log in.' });
      return;
    }

    const decoded = jwt.verify(token, getJwtSecret()) as { id: string; email: string };
    const user = await prisma.user.findUnique({
      where: { id: decoded.id },
      include: {
        ownedBusinesses: { take: 1 },
      },
    });

    if (!user) {
      res.status(401).json({ success: false, message: 'User account no longer exists.' });
      return;
    }

    let customerBusiness = null;
    if (user.role === 'CUSTOMER') {
      const cust = await prisma.customer.findFirst({
        where: {
          OR: [
            { userId: user.id },
            ...(user.phone ? [{ phone: user.phone.trim() }] : []),
            { email: user.email },
          ],
        },
        select: { id: true, businessId: true, userId: true },
      });
      if (cust) {
        customerBusiness = cust;
        // Auto-connect customer record to user if not yet connected
        if (!cust.userId) {
          await prisma.customer.update({
            where: { id: cust.id },
            data: { userId: user.id },
          }).catch(() => {});
        }
      }
    }
    const businessId = user.businessId || user.ownedBusinesses[0]?.id || customerBusiness?.businessId;

    req.user = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role as any,
      phone: user.phone,
      businessId,
      isEmailVerified: user.isEmailVerified,
    };
    req.businessId = businessId;

    next();
  } catch (error) {
    res.status(401).json({ success: false, message: 'Invalid or expired session. Please log in again.' });
  }
};

export const requireBusiness = (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void => {
  if (!req.businessId) {
    res.status(403).json({ success: false, message: 'No registered Kirana business associated with this account.' });
    return;
  }
  next();
};

export const requireRole = (allowedRoles: string[]) => {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user || !allowedRoles.includes(req.user.role)) {
      res.status(403).json({ success: false, message: 'Access denied: insufficient permissions.' });
      return;
    }
    next();
  };
};

