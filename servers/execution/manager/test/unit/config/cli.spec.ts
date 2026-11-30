import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import resolveConfigPath, {
  CONFIG_PATH_VARIABLE,
} from '../../../src/config/cli.js';

describe('resolveConfigPath', () => {
  const originalEnv = process.env[CONFIG_PATH_VARIABLE];
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'execms-cli-'));
    delete process.env[CONFIG_PATH_VARIABLE];
  });

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env[CONFIG_PATH_VARIABLE];
    } else {
      process.env[CONFIG_PATH_VARIABLE] = originalEnv;
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('resolves --config and -c flags when file exists', () => {
    const cfg = path.join(tempDir, 'em.yaml');
    writeFileSync(cfg, 'server:\n  port: 4004\n', 'utf8');

    expect(resolveConfigPath(['node', 'main.js', '--config', cfg])).toBe(cfg);
    expect(resolveConfigPath(['node', 'main.js', '-c', cfg])).toBe(cfg);
    expect(resolveConfigPath(['node', 'main.js', `--config=${cfg}`])).toBe(cfg);
  });

  it('throws when --config or env var points to missing file', () => {
    const missing = path.join(tempDir, 'missing.yaml');
    expect(() =>
      resolveConfigPath(['node', 'main.js', '--config', missing]),
    ).toThrow('does not exist');

    process.env[CONFIG_PATH_VARIABLE] = missing;
    expect(() => resolveConfigPath(['node', 'main.js'])).toThrow(
      'does not exist',
    );
  });

  it('throws when flag value is omitted', () => {
    expect(() => resolveConfigPath(['node', 'main.js', '--config'])).toThrow(
      'requires a file path',
    );
    expect(() =>
      resolveConfigPath(['node', 'main.js', '--config=   ']),
    ).toThrow('requires a file path');
  });
});
