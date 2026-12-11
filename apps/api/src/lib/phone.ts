import { z } from 'zod';

/** E.164: + followed by up to 15 digits, first digit non-zero. */
export const e164 = z
  .string()
  .trim()
  .regex(/^\+[1-9]\d{6,14}$/, 'Phone number must be in E.164 format, e.g. +14155550123');
