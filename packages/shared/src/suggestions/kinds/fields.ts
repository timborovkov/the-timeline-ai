import { z } from 'zod';

import { UUID_RE } from '#src/identifiers.js';

export const uuid = z.string().regex(UUID_RE);

export const blankStringAsNull = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => {
    if (typeof value === 'string' && value.trim() === '') return null;
    return value;
  }, schema);

export const blankStringAsUndefined = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => {
    if (typeof value === 'string' && value.trim() === '') return undefined;
    return value;
  }, schema.optional());

export const localRef = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9_-]{0,79}$/);
