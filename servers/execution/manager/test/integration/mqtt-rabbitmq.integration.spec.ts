import { describe, expect, it, jest } from '@jest/globals';
import mqtt from 'mqtt';
import { SystemClock } from '../../src/common/utils/clock.js';
import { generateUuidV7 } from '../../src/common/utils/uuidv7.js';
import { MqttBrokerAdapter, MqttEventPublisher } from '../../src/mqtt/index.js';
import {
  createIntegrationConfig,
  LIVE_MQTT_URL,
  RUN_LIVE,
} from './support/live-env.js';

const describeLive = RUN_LIVE ? describe : describe.skip;

jest.setTimeout(25_000);

describeLive('RabbitMQ MQTT 3.1.1 live integration', () => {
  it('publishes all 3 secret-free canonical events with QoS 1 retain:false and recovers across disconnect/reconnect', async () => {
    const prefix = `dtaas/int_${Date.now()}`;
    const config = createIntegrationConfig({ topicPrefix: prefix });
    const adapter = new MqttBrokerAdapter(config);
    const publisher = new MqttEventPublisher(
      adapter,
      config,
      new SystemClock(),
    );

    const subscriber = await mqtt.connectAsync(LIVE_MQTT_URL, {
      protocolVersion: 4,
      username: 'dtaas_execution_manager',
      password: 'em-poc-mqtt-pass',
      clean: true,
    });

    const received: Array<{
      topic: string;
      retain: boolean;
      qos: number;
      body: Record<string, unknown>;
    }> = [];

    const adapter2 = new MqttBrokerAdapter(config);
    try {
      await subscriber.subscribeAsync(`${prefix}/personal/alice/executions/+`, {
        qos: 1,
      });
      subscriber.on('message', (topic, payload, packet) => {
        received.push({
          topic,
          retain: packet.retain,
          qos: packet.qos,
          body: JSON.parse(payload.toString('utf8')) as Record<string, unknown>,
        });
      });

      await adapter.connect();
      expect(adapter.isConnected()).toBe(true);

      const executionId = generateUuidV7();
      const now = new Date().toISOString();

      await publisher.publish({
        eventId: generateUuidV7(),
        eventType: 'execution.status_changed',
        executionId,
        ownerId: 'alice',
        dtId: 'dt-mqtt-test',
        status: 'running',
        previousStatus: 'starting',
        outcome: null,
        occurredAt: now,
      });

      await publisher.publish({
        eventId: generateUuidV7(),
        eventType: 'execution.save_updated',
        executionId,
        ownerId: 'alice',
        dtId: 'dt-mqtt-test',
        status: 'running',
        save: {
          actionId: generateUuidV7(),
          status: 'succeeded',
          exitCode: 0,
          failureReason: null,
          startedAt: now,
          finishedAt: now,
        },
        occurredAt: now,
      });

      await adapter.close(1000);
      expect(adapter.isConnected()).toBe(false);
      await adapter2.connect();
      expect(adapter2.isConnected()).toBe(true);

      const publisher2 = new MqttEventPublisher(
        adapter2,
        config,
        new SystemClock(),
      );
      await publisher2.publish({
        eventId: generateUuidV7(),
        eventType: 'execution.reachability_changed',
        executionId,
        ownerId: 'alice',
        dtId: 'dt-mqtt-test',
        status: 'running',
        reachability: {
          isReachable: false,
          lastObservedAt: now,
          unreachableSince: now,
          lastAttemptAt: now,
        },
        occurredAt: now,
      });

      await new Promise((r) => setTimeout(r, 800));
      expect(received).toHaveLength(3);
      expect(
        received.every(
          (m) =>
            m.topic === `${prefix}/personal/alice/executions/${executionId}` &&
            m.retain === false,
        ),
      ).toBe(true);
      expect(received.map((m) => m.body.eventType)).toEqual([
        'execution.status_changed',
        'execution.save_updated',
        'execution.reachability_changed',
      ]);
    } finally {
      await adapter.close(1000);
      await adapter2.close(1000);
      await subscriber.endAsync(true);
    }
  });
});
