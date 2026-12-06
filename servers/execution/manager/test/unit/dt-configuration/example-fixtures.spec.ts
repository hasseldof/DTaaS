import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from '@jest/globals';
import { DtConfigurationInterpreter } from '../../../src/dt-configuration/index.js';

const EXAMPLES_DIR = path.resolve(process.cwd(), 'examples', 'dt-configs');

describe('Canonical 0.1-alpha DT configuration examples', () => {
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
    expect(normalized.schemaVersion).toBe('0.1-alpha');
    expect(normalized.metadata.dtId.length).toBeGreaterThan(0);

    if (filename === 'docker-oneoff-inline.yaml') {
      expect(normalized.compute.platform).toBe('DOCKER');
      expect(normalized.compute.mode).toBe('ONE_OFF');
      expect(normalized.stagedArtifacts).toHaveLength(1);
      expect(normalized.lifecycleCommands?.execute).toEqual([
        '/dt/lifecycle/execute',
      ]);
    } else if (filename === 'docker-oneoff-git-connected.yaml') {
      expect(normalized.compute.platform).toBe('DOCKER');
      expect(normalized.compute.mode).toBe('ONE_OFF');
      expect(normalized.stagedArtifacts).toHaveLength(1);
      expect(normalized.stagedArtifacts[0]?.source).toMatchObject({
        kind: 'git',
        ref: 'v1.0.0',
        subpath: 'subpath-dt',
      });
      expect(normalized.runtimeConnections.map((c) => c.origin)).toEqual(
        expect.arrayContaining([
          'linked_data',
          'external_service',
          'physical_twin',
        ]),
      );
    } else if (filename === 'docker-continuous-lifecycle.yaml') {
      expect(normalized.compute.platform).toBe('DOCKER');
      expect(normalized.compute.mode).toBe('CONTINUOUS');
      expect(normalized.lifecycleCommands).toEqual({
        execute: ['/dt/lifecycle/execute'],
        save: ['/dt/lifecycle/save'],
        terminate: ['/dt/lifecycle/terminate'],
      });
    } else if (filename === 'gitlab-oneoff.yaml') {
      expect(normalized.compute.platform).toBe('GITLAB_CI');
      expect(normalized.compute.mode).toBe('ONE_OFF');
      expect(normalized.compute.gitlabOptions?.dtName).toBe(
        'mass-spring-damper',
      );
      expect(normalized.compute.timeouts.maxRuntimeSec).toBe(300);
    }
  });
});
