import { randomBytes } from 'crypto';

// 8 random bytes encode to exactly 11 base64url characters (64 bits of entropy).
export function generatePublicId(): string {
  return randomBytes(8).toString('base64url');
}
