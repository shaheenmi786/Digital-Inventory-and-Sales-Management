import express, { Application, Request, Response } from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import path from 'path';
import fs from 'fs';
import { getJwtSecret } from './config/env';

import authRoutes from './routes/auth.routes';
import businessRoutes from './routes/business.routes';
import productRoutes from './routes/product.routes';
import inventoryRoutes from './routes/inventory.routes';
import orderRoutes from './routes/order.routes';
import customerRoutes from './routes/customer.routes';
import reportRoutes from './routes/report.routes';
import offerRoutes from './routes/offer.routes';
import notificationRoutes from './routes/notification.routes';
import binRoutes from './routes/bin.routes';
import uploadRoutes from './routes/upload.routes';
import categoryRoutes from './routes/category.routes';
import { errorHandler } from './middlewares/errorHandler';

export const getAllowedOrigins = (): string[] => {
  const origins: string[] = [
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:5002',
    'http://127.0.0.1:5002',
  ];

  if (process.env.FRONTEND_URL) {
    const urls = process.env.FRONTEND_URL.split(',').map((u) => u.trim().replace(/\/+$/, ''));
    origins.push(...urls);
  }

  if (process.env.ALLOWED_ORIGINS) {
    const urls = process.env.ALLOWED_ORIGINS.split(',').map((u) => u.trim().replace(/\/+$/, ''));
    origins.push(...urls);
  }

  if (process.env.VERCEL_URL) {
    origins.push(`https://${process.env.VERCEL_URL.trim().replace(/\/+$/, '')}`);
  }

  return Array.from(new Set(origins.filter(Boolean)));
};

export const isOriginAllowed = (origin: string, allowedOrigins: string[]): boolean => {
  const normalizedOrigin = origin.trim().replace(/\/+$/, '');

  if (allowedOrigins.includes(normalizedOrigin)) {
    return true;
  }

  // Allow Vercel preview/production deployments if VERCEL environment is active
  if (process.env.VERCEL && /^https:\/\/[a-zA-Z0-9_.-]+\.vercel\.app$/.test(normalizedOrigin)) {
    return true;
  }

  return false;
};

export const createApp = (): Application => {
  // Fail fast if mandatory JWT secret is missing.
  getJwtSecret();

  const app = express();

  const allowedOrigins = getAllowedOrigins();

  // CORS configuration with strict origin whitelist check
  app.use(
    cors({
      origin: (origin, callback) => {
        // Allow requests with no origin (e.g. mobile apps, server-to-server, curl, same-origin)
        if (!origin || isOriginAllowed(origin, allowedOrigins)) {
          callback(null, true);
        } else {
          const corsError = new Error('Blocked by CORS policy: Origin is not allowed.');
          (corsError as any).statusCode = 403;
          callback(corsError);
        }
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'Cookie', 'X-Requested-With'],
      maxAge: 86400,
    })
  );

  app.use(cookieParser());
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));

  // Static uploads directory (supports Vercel /tmp or local uploads)
  const uploadsPath = process.env.VERCEL
    ? path.join('/tmp', 'uploads')
    : path.join(process.cwd(), 'uploads');

  if (!fs.existsSync(uploadsPath)) {
    try {
      fs.mkdirSync(uploadsPath, { recursive: true });
    } catch { }
  }
  const staticUploadOptions = {
    setHeaders: (res: Response) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
    },
  };
  app.use('/uploads', express.static(uploadsPath, staticUploadOptions));
  app.use('/api/uploads', express.static(uploadsPath, staticUploadOptions));

  // Health check endpoints
  const handleHealth = (req: Request, res: Response) => {
    res.json({
      status: 'ok',
      service: 'Digital Kirana API Engine',
      environment: process.env.NODE_ENV || 'production',
      vercel: Boolean(process.env.VERCEL),
      timestamp: new Date().toISOString(),
    });
  };

  app.get('/api/health', handleHealth);
  app.get('/health', handleHealth);

  // Mount routes for both /api/* and /* (supports direct Vercel serverless functions & local proxy)
  const registerRoutes = (prefix = '') => {
    app.use(`${prefix}/auth`, authRoutes);
    app.use(`${prefix}/business`, businessRoutes);
    app.use(`${prefix}/products`, productRoutes);
    app.use(`${prefix}/inventory`, inventoryRoutes);
    app.use(`${prefix}/orders`, orderRoutes);
    app.use(`${prefix}/customers`, customerRoutes);
    app.use(`${prefix}/reports`, reportRoutes);
    app.use(`${prefix}/offers`, offerRoutes);
    app.use(`${prefix}/notifications`, notificationRoutes);
    app.use(`${prefix}/bin`, binRoutes);
    app.use(`${prefix}/upload`, uploadRoutes);
    app.use(`${prefix}/categories`, categoryRoutes);
  };

  registerRoutes('/api');
  registerRoutes('');

  // Central error handler
  app.use(errorHandler);

  return app;
};

export default createApp;
