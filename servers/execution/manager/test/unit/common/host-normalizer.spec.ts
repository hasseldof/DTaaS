import { describe, expect, it } from '@jest/globals';
import {
  assertHttpsUrl,
  extractNormalizedUriHost,
  normalizeHost,
  normalizeRegistryHost,
} from '../../../src/common/utils/host-normalizer.js';

describe('host-normalizer', () => {
  it('lowercases, strips trailing dots, and strips default ports', () => {
    expect(normalizeHost('GitLab.Example.ORG.:443', 'https:')).toBe(
      'gitlab.example.org',
    );
    expect(normalizeHost('INTERNAL.HOST.:80', 'http:')).toBe('internal.host');
    expect(normalizeHost('registry.local:5000', 'https:')).toBe(
      'registry.local:5000',
    );
  });

  it('rejects empty hosts', () => {
    expect(() => normalizeHost('   ')).toThrow('Host must not be empty');
  });

  it('extracts and normalizes URI hosts while preserving non-default ports', () => {
    expect(
      extractNormalizedUriHost(
        'https://Influx.Lab.Example.ORG:8086/api',
        'external_service',
      ),
    ).toBe('influx.lab.example.org:8086');
    expect(
      extractNormalizedUriHost(
        'https://GitLab.Example.org:443/a/b.git',
        'asset_store',
      ),
    ).toBe('gitlab.example.org');
    expect(() => extractNormalizedUriHost('not-a-url', 'asset_store')).toThrow(
      'Invalid asset_store URI',
    );
  });

  it('normalizes Docker image registry hosts including Docker Hub aliases', () => {
    expect(normalizeRegistryHost('python:3.12')).toBe('docker.io');
    expect(normalizeRegistryHost('library/alpine:3.21')).toBe('docker.io');
    expect(normalizeRegistryHost('docker.io/org/image:1.0')).toBe('docker.io');
    expect(normalizeRegistryHost('index.docker.io/v1/org/img')).toBe(
      'docker.io',
    );
    expect(normalizeRegistryHost('registry-1.docker.io/org/img')).toBe(
      'docker.io',
    );
    expect(normalizeRegistryHost('Registry.Example.org:443/dt/img:1')).toBe(
      'registry.example.org',
    );
    expect(normalizeRegistryHost('localhost:5000/dt/img:latest')).toBe(
      'localhost:5000',
    );
  });

  it('enforces https:// in assertHttpsUrl', () => {
    const parsed = assertHttpsUrl('https://gitlab.example.org/repo.git', 'Git');
    expect(parsed.hostname).toBe('gitlab.example.org');
    expect(() =>
      assertHttpsUrl('http://gitlab.example.org/repo.git', 'Git'),
    ).toThrow('must use https://');
    expect(() => assertHttpsUrl('file:///etc/passwd', 'Git')).toThrow(
      'must use https://',
    );
  });
});
