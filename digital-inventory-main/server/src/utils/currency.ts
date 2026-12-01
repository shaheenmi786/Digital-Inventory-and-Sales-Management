import { Prisma } from '@prisma/client';

/**
 * Converts a Prisma Decimal, numeric string, or number into a JS number.
 */
export function toMoney(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (Prisma.Decimal.isDecimal(value)) return value.toNumber();
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Rounds a monetary figure to 2 decimal places.
 */
export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Recursively converts Prisma Decimal fields in query results into plain JS numbers
 * so arithmetic and JSON serialization emit consistent numeric values.
 */
export function serializeDecimals<T>(data: T): T {
  if (data === null || data === undefined) return data;
  if (Prisma.Decimal.isDecimal(data)) {
    return data.toNumber() as unknown as T;
  }
  if (data instanceof Date || typeof data !== 'object') {
    return data;
  }
  if (Array.isArray(data)) {
    return data.map((item) => serializeDecimals(item)) as unknown as T;
  }
  const output: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(data as Record<string, unknown>)) {
    output[key] = serializeDecimals(val);
  }
  return output as T;
}
