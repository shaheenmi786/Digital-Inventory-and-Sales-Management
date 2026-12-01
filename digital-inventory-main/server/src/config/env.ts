import dotenv from 'dotenv';
import path from 'path';

// Load environment variables before any module reads required configuration.
dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

/**
 * Returns the configured JWT signing secret or throws to abort startup.
 */
export function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET?.trim();
  if (!secret) {
    throw new Error('FATAL: JWT_SECRET environment variable is required and cannot be empty.');
  }
  return secret;
}
