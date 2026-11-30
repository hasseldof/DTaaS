import { describe, expect, it } from '@jest/globals';
import { z } from 'zod';
import { AppError } from '../../../src/common/errors/app.error.js';
import ZodValidationPipe from '../../../src/common/pipes/zod-validation.pipe.js';

describe('ZodValidationPipe', () => {
  const schema = z.object({
    name: z.string().min(2),
    count: z.number().int().positive(),
  });
  const pipe = new ZodValidationPipe(schema);

  it('returns parsed data when input satisfies schema', () => {
    expect(pipe.transform({ name: 'alice', count: 3 })).toEqual({
      name: 'alice',
      count: 3,
    });
  });

  it('throws AppError validation_failed with structured issues on failure', () => {
    try {
      pipe.transform({ name: 'a', count: -1 });
      throw new Error('Expected validation error');
    } catch (error: unknown) {
      expect(error).toBeInstanceOf(AppError);
      const appError = error as AppError;
      expect(appError.code).toBe('validation_failed');
      expect(appError.status).toBe(400);
      expect(appError.issues).toHaveLength(2);
      expect(appError.issues?.[0]?.path).toBe('name');
    }
  });
});
