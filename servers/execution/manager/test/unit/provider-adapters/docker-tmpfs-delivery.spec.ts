import { Readable } from 'node:stream';
import { describe, expect, it } from '@jest/globals';
import tar from 'tar-stream';
import { AppError } from '../../../src/common/errors/app.error.js';
import {
  buildRuntimeBundleTar,
  deliverRuntimeBundleTmpfs,
  type IDockerContainer,
} from '../../../src/provider-adapters/index.js';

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
  it('builds a self-terminating tar with 0600 runtime-config.json and .ready owned by container uid:gid', async () => {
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
        name: 'runtime-config.json',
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

  it('delivers runtime bundle via exact-byte head pipe and demuxes failure on non-zero exit', async () => {
    const tarBuf = await buildRuntimeBundleTar('{"ok":true}', 1000, 1000);
    const seenExecs: Array<{
      Cmd: string[];
      AttachStdin?: boolean;
      AttachStdout?: boolean;
      AttachStderr?: boolean;
      Tty?: boolean;
      payload?: Buffer;
    }> = [];

    const containerOk = {
      exec: async (options: {
        readonly Cmd: string[];
        readonly AttachStdin?: boolean;
        readonly AttachStdout?: boolean;
        readonly AttachStderr?: boolean;
        readonly Tty?: boolean;
      }) => ({
        id: 'exec-ok',
        startAndDrain: async (stdinPayload?: Buffer) => {
          seenExecs.push({ ...options, payload: stdinPayload });
          return '';
        },
        inspect: async () => ({ Running: false, ExitCode: 0 }),
      }),
    } as unknown as IDockerContainer;

    await deliverRuntimeBundleTmpfs(containerOk, tarBuf);
    expect(seenExecs).toHaveLength(1);
    expect(seenExecs[0]?.Cmd).toEqual([
      '/bin/sh',
      '-c',
      `head -c ${tarBuf.byteLength} | tar -xf - -C /run/dt-runtime`,
    ]);
    expect(seenExecs[0]?.AttachStdin).toBe(true);
    expect(seenExecs[0]?.Tty).toBe(false);
    expect(seenExecs[0]?.payload?.equals(tarBuf)).toBe(true);

    const containerFail = {
      exec: async () => ({
        id: 'exec-fail',
        startAndDrain: async () => 'tar: short read',
        inspect: async () => ({ Running: false, ExitCode: 2 }),
      }),
    } as unknown as IDockerContainer;

    await expect(
      deliverRuntimeBundleTmpfs(containerFail, tarBuf),
    ).rejects.toThrow(AppError);
  });
});
