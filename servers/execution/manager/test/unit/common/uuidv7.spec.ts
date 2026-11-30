import { describe, expect, it } from '@jest/globals';
import { generateUuidV7 } from '../../../src/common/utils/uuidv7.js';

const UUID_V7_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('generateUuidV7', () => {
  it('generates RFC 9562 v7 UUIDs with monotonic timestamp prefix', () => {
    const earlier = generateUuidV7(1_700_000_000_000);
    const later = generateUuidV7(1_700_000_005_000);

    expect(earlier).toMatch(UUID_V7_REGEX);
    expect(later).toMatch(UUID_V7_REGEX);
    expect(later > earlier).toBe(true);
    expect(earlier).not.toBe(generateUuidV7(1_700_000_000_000));
  });
});
