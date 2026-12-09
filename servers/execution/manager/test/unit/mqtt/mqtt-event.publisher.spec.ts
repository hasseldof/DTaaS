import { describe, expect, it } from '@jest/globals';
import type { IConfig } from '../../../src/config/config.interface.js';
import {
  type ExecutionDomainEvent,
  type IMqttBroker,
  MqttEventPublisher,
  type OutboundMqttMessage,
} from '../../../src/mqtt/index.js';

function makeConfig(enabled = true, eventMaxAgeSec = 86400): IConfig {
  return {
    getMqtt: () => ({
      enabled,
      url: 'mqtt://127.0.0.1:1883',
      username: 'dtaas_execution_manager',
      clientIdPrefix: 'execms',
      topicPrefix: 'dtaas/execution-manager',
      eventMaxAgeSec,
      shutdownTimeoutMs: 1000,
    }),
  } as unknown as IConfig;
}

describe('MqttEventPublisher', () => {
  it('publishes all 3 canonical secret-free schemas with QoS 1 and retain=false', async () => {
    const published: OutboundMqttMessage[] = [];
    const broker: IMqttBroker = {
      connect: async () => {},
      publish: async (msg) => {
        published.push(msg);
      },
      isConnected: () => true,
      close: async () => {},
    };
    const now = new Date('2026-12-04T09:00:00.000Z');
    const publisher = new MqttEventPublisher(broker, makeConfig(), {
      now: () => now,
    });

    const events: ExecutionDomainEvent[] = [
      {
        eventId: 'evt-1',
        eventType: 'execution.status_changed',
        executionId: 'exec-1',
        ownerId: 'user-alice-1',
        dtId: 'incubator',
        status: 'failed',
        previousStatus: 'running',
        outcome: {
          reason: 'out_of_memory',
          detail: 'OOMKilled',
          exitCode: 137,
          at: new Date('2026-12-04T08:59:59.000Z'),
        },
        occurredAt: new Date('2026-12-04T08:59:59.000Z'),
      },
      {
        eventId: 'evt-2',
        eventType: 'execution.save_updated',
        executionId: 'exec-1',
        ownerId: 'user-alice-1',
        dtId: 'incubator',
        status: 'running',
        save: {
          actionId: 'act-1',
          status: 'succeeded',
          exitCode: 0,
          failureReason: null,
          startedAt: new Date('2026-12-04T08:58:00.000Z'),
          finishedAt: new Date('2026-12-04T08:58:05.000Z'),
        },
        occurredAt: new Date('2026-12-04T08:58:05.000Z'),
      },
      {
        eventId: 'evt-3',
        eventType: 'execution.reachability_changed',
        executionId: 'exec-1',
        ownerId: 'user-alice-1',
        dtId: 'incubator',
        status: 'running',
        reachability: {
          isReachable: false,
          lastObservedAt: new Date('2026-12-04T08:50:00.000Z'),
          unreachableSince: new Date('2026-12-04T08:59:00.000Z'),
          lastAttemptAt: new Date('2026-12-04T08:59:00.000Z'),
        },
        occurredAt: new Date('2026-12-04T08:59:00.000Z'),
      },
    ];

    for (const evt of events) {
      await publisher.publish(evt);
    }

    expect(published).toHaveLength(3);
    for (const msg of published) {
      expect(msg.topic).toBe(
        'dtaas/execution-manager/personal/user-alice-1/executions/exec-1',
      );
      expect(msg.qos).toBe(1);
      expect(msg.retain).toBe(false);
      const parsed = JSON.parse(String(msg.payload)) as Record<string, unknown>;
      expect(parsed.schemaVersion).toBe('1');
      expect(parsed.ownerId).toBeUndefined();
    }
  });

  it('drops stale events, skips non-conforming subs, and propagates broker publish failures for pg-boss retry', async () => {
    const published: OutboundMqttMessage[] = [];
    let shouldFail = false;
    const broker: IMqttBroker = {
      connect: async () => {},
      publish: async (msg) => {
        if (shouldFail) throw new Error('MQTT broker is not connected');
        published.push(msg);
      },
      isConnected: () => !shouldFail,
      close: async () => {},
    };
    const now = new Date('2026-12-04T12:00:00.000Z');
    const publisher = new MqttEventPublisher(broker, makeConfig(true, 60), {
      now: () => now,
    });

    // Stale event (> 60s old) is dropped without error
    await publisher.publish({
      eventId: 'evt-stale',
      eventType: 'execution.status_changed',
      executionId: 'exec-1',
      ownerId: 'alice',
      dtId: 'dt',
      status: 'running',
      previousStatus: 'starting',
      outcome: null,
      occurredAt: new Date('2026-12-04T11:58:00.000Z'),
    });

    // Non-conforming OIDC sub is skipped gracefully without crashing
    await publisher.publish({
      eventId: 'evt-bad-sub',
      eventType: 'execution.status_changed',
      executionId: 'exec-1',
      ownerId: 'alice.invalid/sub',
      dtId: 'dt',
      status: 'running',
      previousStatus: 'starting',
      outcome: null,
      occurredAt: new Date('2026-12-04T11:59:50.000Z'),
    });
    expect(published).toHaveLength(0);

    shouldFail = true;
    await expect(
      publisher.publish({
        eventId: 'evt-retry',
        eventType: 'execution.status_changed',
        executionId: 'exec-1',
        ownerId: 'alice',
        dtId: 'dt',
        status: 'running',
        previousStatus: 'starting',
        outcome: null,
        occurredAt: new Date('2026-12-04T11:59:55.000Z'),
      }),
    ).rejects.toThrow('MQTT broker is not connected');
  });
});
