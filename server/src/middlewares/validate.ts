import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';

/**
 * Validates `req.body` against a Zod schema and returns standardized 400 errors.
 * Unknown fields are preserved so existing handlers keep receiving their full payload.
 */
export const validateBody = (schema: z.ZodTypeAny) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      const issues = result.error.issues;
      const firstMessage = issues[0]?.message || 'Invalid request payload.';
      res.status(400).json({
        success: false,
        message: firstMessage,
        errors: issues,
      });
      return;
    }

    const parsed = result.data as Record<string, unknown>;
    req.body = typeof req.body === 'object' && req.body !== null && !Array.isArray(req.body)
      ? { ...req.body, ...parsed }
      : result.data;
    next();
  };
};
