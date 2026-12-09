import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from '@jest/globals';
import type { IConfig } from '../../../src/config/config.interface.js';
import {
  MqttBrokerAdapter,
  MqttLifecycleService,
} from '../../../src/mqtt/index.js';

function lifecycleFor(settings: Record<string, unknown>): MqttLifecycleService {
  const config = {
    getMqtt: () => ({
      enabled: true,
      username: 'execms',
      clientIdPrefix: 'execms_test',
      topicPrefix: 'dtaas/execution-manager',
      eventMaxAgeSec: 86400,
      shutdownTimeoutMs: 100,
      ...settings,
    }),
  } as unknown as IConfig;
  return new MqttLifecycleService(new MqttBrokerAdapter(config), config);
}

describe('MqttLifecycleService', () => {
  it('fails startup when the MQTT CA file cannot be read but not when the broker is unreachable', async () => {
    const closed = createServer();
    await new Promise<void>((resolve) =>
      closed.listen(0, '127.0.0.1', resolve),
    );
    const url = `mqtt://127.0.0.1:${(closed.address() as AddressInfo).port}`;
    await new Promise<void>((resolve) => closed.close(() => resolve()));

    const misconfigured = lifecycleFor({
      url,
      caFile: path.join(tmpdir(), 'execms-missing-ca.pem'),
    });
    await expect(misconfigured.onApplicationBootstrap()).rejects.toThrow(
      /ENOENT/,
    );

    const unreachable = lifecycleFor({ url });
    await expect(unreachable.onApplicationBootstrap()).resolves.toBeUndefined();
    await unreachable.onApplicationShutdown();
  });
});
