import { randomBytes } from 'node:crypto';

function formatUuidHex(bytes: Buffer): string {
  const hex = bytes.toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

export function generateUuidV7(nowMs: number = Date.now()): string {
  const bytes = Buffer.alloc(16);
  const clampedMs = Math.max(0, Math.trunc(nowMs));
  const highBits = Math.floor(clampedMs / 0x1_0000_0000);
  const lowBits = clampedMs >>> 0;

  bytes.writeUInt16BE(highBits & 0xffff, 0);
  bytes.writeUInt32BE(lowBits, 2);

  const rand = randomBytes(10);
  rand.copy(bytes, 6);

  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;

  return formatUuidHex(bytes);
}
