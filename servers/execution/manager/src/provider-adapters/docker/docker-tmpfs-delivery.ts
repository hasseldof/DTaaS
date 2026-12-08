import tar from 'tar-stream';
import { AppError } from '../../common/errors/app.error.js';
import type { IDockerContainer } from './docker-client.factory.js';

export function buildRuntimeBundleTar(
  bundleJson: string,
  uid: number,
  gid: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const pack = tar.pack();
    const chunks: Buffer[] = [];
    pack.on('data', (chunk: unknown) => {
      if (Buffer.isBuffer(chunk)) chunks.push(chunk);
      else if (chunk instanceof Uint8Array) chunks.push(Buffer.from(chunk));
    });
    pack.on('error', reject);
    pack.on('end', () => resolve(Buffer.concat(chunks)));

    const payload = Buffer.from(bundleJson, 'utf8');
    pack.entry(
      {
        name: 'runtime-config.json',
        mode: 0o600,
        uid,
        gid,
        size: payload.byteLength,
      },
      payload,
      (err1) => {
        if (err1) {
          reject(err1);
          return;
        }
        pack.entry(
          { name: '.ready', mode: 0o600, uid, gid, size: 0 },
          '',
          (err2) => {
            if (err2) {
              reject(err2);
              return;
            }
            pack.finalize();
          },
        );
      },
    );
  });
}

export async function hasReadyMarker(
  container: IDockerContainer,
  signal?: AbortSignal,
): Promise<boolean> {
  const exec = await container.exec({
    Cmd: ['test', '-f', '/run/dt-runtime/.ready'],
    AttachStdout: false,
    AttachStderr: false,
  });
  await exec.startAndDrain(undefined, signal);
  const inspected = await exec.inspect();
  return inspected.ExitCode === 0;
}

export async function deliverRuntimeBundleTmpfs(
  container: IDockerContainer,
  tarBuffer: Buffer,
  signal?: AbortSignal,
): Promise<void> {
  // Read exact tar byte count so `tar -xf -` exits immediately without waiting for TCP half-close FIN.
  const exec = await container.exec({
    Cmd: [
      '/bin/sh',
      '-c',
      `head -c ${tarBuffer.byteLength} | tar -xf - -C /run/dt-runtime`,
    ],
    AttachStdin: true,
    AttachStdout: true,
    AttachStderr: true,
    Tty: false,
  });
  const output = await exec.startAndDrain(tarBuffer, signal);
  const inspected = await exec.inspect();
  if (inspected.ExitCode !== 0) {
    throw new AppError(
      'internal_error',
      `Failed to deliver runtime bundle into tmpfs (exit=${inspected.ExitCode}): ${output.trim()}`,
    );
  }
}
