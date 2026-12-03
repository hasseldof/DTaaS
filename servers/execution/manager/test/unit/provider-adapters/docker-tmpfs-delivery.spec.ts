import { Readable } from 'node:stream';
import { describe, expect, it } from '@jest/globals';
import tar from 'tar-stream';
import { buildRuntimeBundleTar } from '../../../src/provider-adapters/index.js';

async function extractBuffer(buf: Buffer): Promise<
  Array<{
    name: string;
    mode?: number;
    uid?: number;
    gid?: number;
    content: string;
  }>
> {
  return new Promise((resolve, reject) => {
    const extract = tar.extract();
    const out: Array<{
      name: string;
      mode?: number;
      uid?: number;
      gid?: number;
      content: string;
    }> = [];
    extract.on('entry', (header, stream, next) => {
      const chunks: Buffer[] = [];
      stream.on('data', (chunk: unknown) => {
        if (Buffer.isBuffer(chunk)) chunks.push(chunk);
      });
      stream.on('end', () => {
        out.push({
          name: header.name,
          mode: header.mode,
          uid: header.uid,
          gid: header.gid,
          content: Buffer.concat(chunks).toString('utf8'),
        });
        next();
      });
      stream.resume();
    });
    extract.on('error', reject);
    extract.on('finish', () => resolve(out));
    Readable.from(buf).pipe(extract);
  });
}

describe('docker-tmpfs-delivery', () => {
  it('builds a self-terminating tar with 0600 connections.json and .ready owned by container uid:gid', async () => {
    const json = JSON.stringify({
      executionId: 'exec-1',
      parameters: { x: 1 },
    });
    const buf = await buildRuntimeBundleTar(json, 1002, 1003);

    // Ends with at least two 512-byte zero EOF blocks so `tar -xf -` exits immediately without half-close hang
    expect(buf.subarray(buf.length - 1024).equals(Buffer.alloc(1024, 0))).toBe(
      true,
    );

    const entries = await extractBuffer(buf);
    expect(entries).toEqual([
      {
        name: 'connections.json',
        mode: 0o600,
        uid: 1002,
        gid: 1003,
        content: json,
      },
      {
        name: '.ready',
        mode: 0o600,
        uid: 1002,
        gid: 1003,
        content: '',
      },
    ]);
  });
});
