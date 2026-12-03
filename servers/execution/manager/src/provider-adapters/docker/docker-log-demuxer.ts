export function demuxDockerStream(buffer: Buffer): string {
  const chunks: Buffer[] = [];
  let offset = 0;
  while (offset + 8 <= buffer.length) {
    const streamType = buffer[offset];
    const headerZero =
      buffer[offset + 1] === 0 &&
      buffer[offset + 2] === 0 &&
      buffer[offset + 3] === 0;
    const size = buffer.readUInt32BE(offset + 4);
    const validType = streamType === 1 || streamType === 2 || streamType === 0;
    if (!validType || !headerZero || offset + 8 + size > buffer.length) {
      return buffer.toString('utf8');
    }
    chunks.push(buffer.subarray(offset + 8, offset + 8 + size));
    offset += 8 + size;
  }
  if (chunks.length === 0 && buffer.length > 0) {
    return buffer.toString('utf8');
  }
  return Buffer.concat(chunks).toString('utf8');
}

export interface SlicedLogResult {
  readonly output: string;
  readonly nextCursor?: string;
}

export function extractNewTimestampedLogs(
  rawText: string,
  previousCursor?: string,
): SlicedLogResult {
  const lines = rawText.split(/\r?\n/).filter((line) => line.length > 0);
  const kept: string[] = [];
  let latestTimestamp = previousCursor;
  for (const line of lines) {
    const spaceIndex = line.indexOf(' ');
    if (spaceIndex <= 0) {
      kept.push(line);
      continue;
    }
    const timestamp = line.slice(0, spaceIndex);
    const payload = line.slice(spaceIndex + 1);
    if (previousCursor !== undefined && timestamp <= previousCursor) {
      continue;
    }
    latestTimestamp = timestamp;
    kept.push(payload);
  }
  return {
    output: kept.join('\n'),
    nextCursor: latestTimestamp,
  };
}

export function cursorToSinceSeconds(cursor?: string): number {
  if (cursor === undefined) return 0;
  const parsedMs = Date.parse(cursor);
  if (Number.isNaN(parsedMs)) return 0;
  return Math.max(0, Math.floor(parsedMs / 1000) - 1);
}
