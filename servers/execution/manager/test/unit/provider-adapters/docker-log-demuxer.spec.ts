import { describe, expect, it } from '@jest/globals';
import {
  cursorToSinceSeconds,
  demuxDockerStream,
  extractNewTimestampedLogs,
} from '../../../src/provider-adapters/index.js';

function encodeDockerFrame(streamType: 1 | 2, text: string): Buffer {
  const payload = Buffer.from(text, 'utf8');
  const header = Buffer.alloc(8);
  header[0] = streamType;
  header.writeUInt32BE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

describe('docker-log-demuxer', () => {
  it('demuxes 8-byte stdout/stderr Docker log frames and falls back cleanly on plain text', () => {
    const multiplexed = Buffer.concat([
      encodeDockerFrame(1, '2026-12-03T10:00:00.000Z stdout line\n'),
      encodeDockerFrame(2, '2026-12-03T10:00:01.000Z stderr line\n'),
    ]);
    expect(demuxDockerStream(multiplexed)).toBe(
      '2026-12-03T10:00:00.000Z stdout line\n2026-12-03T10:00:01.000Z stderr line\n',
    );
    expect(demuxDockerStream(Buffer.from('plain output'))).toBe('plain output');
  });

  it('slices new timestamped log lines incrementally and derives since seconds', () => {
    const raw = [
      '2026-12-03T10:00:01.100Z line-1',
      '2026-12-03T10:00:02.200Z line-2',
      '2026-12-03T10:00:03.300Z line-3',
    ].join('\n');

    const first = extractNewTimestampedLogs(raw, undefined);
    expect(first.output).toBe('line-1\nline-2\nline-3');
    expect(first.nextCursor).toBe('2026-12-03T10:00:03.300Z');

    const delta = extractNewTimestampedLogs(
      `${raw}\n2026-12-03T10:00:04.400Z line-4`,
      first.nextCursor,
    );
    expect(delta.output).toBe('line-4');
    expect(delta.nextCursor).toBe('2026-12-03T10:00:04.400Z');

    expect(cursorToSinceSeconds(undefined)).toBe(0);
    expect(cursorToSinceSeconds('2026-12-03T10:00:03.900Z')).toBe(
      Math.floor(Date.parse('2026-12-03T10:00:03.900Z') / 1000) - 1,
    );
  });
});
