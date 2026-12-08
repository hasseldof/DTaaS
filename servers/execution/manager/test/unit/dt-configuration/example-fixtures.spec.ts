import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from '@jest/globals';
import {
  DtConfigurationInterpreter,
  getLinkedAssets,
  getStagedAssets,
} from '../../../src/dt-configuration/index.js';

const EXAMPLES_DIR = path.resolve(process.cwd(), 'examples', 'dt-configs');

describe('Canonical dtaas/dt/*/v1alpha1 DT configuration examples', () => {
  const interpreter = new DtConfigurationInterpreter();
  const exampleFiles = readdirSync(EXAMPLES_DIR)
    .filter((name) => name.endsWith('.yaml'))
    .sort();

  it('ships all four canonical example fixtures', () => {
    expect(exampleFiles).toEqual([
      'docker-continuous-lifecycle.yaml',
      'docker-oneoff-git-connected.yaml',
      'docker-oneoff-inline.yaml',
      'gitlab-oneoff.yaml',
    ]);
  });

  it.each(exampleFiles)('validates %s cleanly', (filename) => {
    const raw = readFileSync(path.join(EXAMPLES_DIR, filename), 'utf8');
    const normalized = interpreter.interpret(raw);
    expect(normalized.manifest.id.length).toBeGreaterThan(0);
    expect(normalized.infrastructure.image).toBe('alpine:3.21');

    if (filename === 'docker-oneoff-inline.yaml') {
      expect(normalized.manifest.mode).toBe('one_off');
      expect(getStagedAssets(normalized)).toHaveLength(1);
      expect(normalized.manifest.lifecycle.execute).toEqual([
        '/dt/lifecycle/execute',
      ]);
    } else if (filename === 'docker-oneoff-git-connected.yaml') {
      expect(normalized.manifest.mode).toBe('one_off');
      expect(getStagedAssets(normalized)).toHaveLength(1);
      expect(getStagedAssets(normalized)[0]?.source).toMatchObject({
        type: 'git',
        tag: 'v1.0.0',
        subpath: 'subpath-dt',
      });
      expect(getLinkedAssets(normalized)).toHaveLength(1);
      expect(normalized.externalServices).toHaveLength(1);
      expect(normalized.physicalTwins).toHaveLength(1);
    } else if (filename === 'docker-continuous-lifecycle.yaml') {
      expect(normalized.manifest.mode).toBe('continuous');
      expect(normalized.manifest.lifecycle).toEqual({
        execute: ['/dt/lifecycle/execute'],
        save: ['/dt/lifecycle/save'],
        terminate: ['/dt/lifecycle/terminate'],
      });
    } else if (filename === 'gitlab-oneoff.yaml') {
      expect(normalized.manifest.mode).toBe('one_off');
      expect(normalized.manifest.id).toBe('mass-spring-damper');
      expect(normalized.infrastructure.provider).toEqual({
        scope: 'user',
        name: 'alice-gitlab',
      });
      expect(normalized.infrastructure.timeouts.maxRuntimeSec).toBe(300);
    }
  });
});
