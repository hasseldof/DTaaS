import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from '@jest/globals';
import { Aedes } from 'aedes';
import type { IConfig } from '../../../src/config/config.interface.js';
import { MqttBrokerAdapter } from '../../../src/mqtt/index.js';

describe('MqttBrokerAdapter (against live Aedes MQTT 3.1.1 broker)', () => {
  let broker: Aedes;
  let server: net.Server;
  let port: number;
  const received: Array<{ topic: string; payload: string; retain: boolean }> =
    [];

  beforeAll(async () => {
    broker = await Aedes.createBroker();
    broker.on('publish', (packet) => {
      if (!packet.topic.startsWith('$SYS')) {
        received.push({
          topic: packet.topic,
          payload: packet.payload.toString('utf8'),
          retain: packet.retain,
        });
      }
    });
    server = net.createServer(broker.handle);
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => broker.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('connects over MQTT 3.1.1, publishes QoS 1 non-retained JSON, and closes cleanly', async () => {
    const config = {
      getMqtt: () => ({
        enabled: true,
        url: `mqtt://127.0.0.1:${port}`,
        username: 'execms',
        password: 'pw',
        clientIdPrefix: 'execms_test',
        topicPrefix: 'dtaas/execution-manager',
        eventMaxAgeSec: 86400,
        shutdownTimeoutMs: 500,
      }),
    } as unknown as IConfig;

    const adapter = new MqttBrokerAdapter(config);
    expect(adapter.isConnected()).toBe(false);

    await adapter.connect();
    expect(adapter.isConnected()).toBe(true);

    const topic = 'dtaas/execution-manager/personal/alice/executions/exec-1';
    const payload = JSON.stringify({ status: 'running' });
    await adapter.publish({ topic, payload, qos: 1, retain: false });

    await new Promise((r) => setTimeout(r, 50));
    expect(received).toContainEqual({ topic, payload, retain: false });

    await adapter.close(500);
    expect(adapter.isConnected()).toBe(false);
    await expect(
      adapter.publish({ topic, payload, qos: 1, retain: false }),
    ).rejects.toThrow('MQTT broker is not connected');
  });
});
