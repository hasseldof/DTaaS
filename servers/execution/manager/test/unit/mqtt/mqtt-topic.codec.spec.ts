import { describe, expect, it } from '@jest/globals';
import {
  buildExecutionEventTopic,
  validateSegment,
  validateTopicPrefix,
} from '../../../src/mqtt/index.js';

describe('MqttTopicCodec', () => {
  it('validates individual segments and multi-segment prefixes strictly', () => {
    expect(validateSegment('alice-123_abc')).toBe(true);
    expect(validateSegment('0194b8c2-7d3a-7f10-9c21-8e2a4b5c6d7e')).toBe(true);

    for (const invalid of [
      '',
      'alice.doe',
      'alice/bob',
      'user+1',
      'user#all',
      'a|b',
      'alice@example.org',
      '$sys',
      '-leading-dash',
      'with space',
    ]) {
      expect(validateSegment(invalid)).toBe(false);
    }

    expect(validateTopicPrefix('dtaas/execution-manager')).toBe(true);
    expect(validateTopicPrefix('dtaas.execution-manager')).toBe(false);
    expect(validateTopicPrefix('dtaas/+/exec')).toBe(false);
  });

  it('builds owner-scoped outbound topics or returns null for non-conforming sub', () => {
    expect(
      buildExecutionEventTopic(
        'dtaas/execution-manager',
        '0194-alice',
        'exec-1',
      ),
    ).toBe('dtaas/execution-manager/personal/0194-alice/executions/exec-1');

    expect(
      buildExecutionEventTopic(
        'dtaas/execution-manager',
        'alice|123',
        'exec-1',
      ),
    ).toBeNull();
  });
});
