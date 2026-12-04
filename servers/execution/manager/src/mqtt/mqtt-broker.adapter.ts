import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Inject, Injectable, Logger } from '@nestjs/common';
import mqtt, { type IClientOptions, type MqttClient } from 'mqtt';
import { describeError } from '../common/errors/app.error.js';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import type {
  IMqttBroker,
  OutboundMqttMessage,
} from './interfaces/mqtt-broker.interface.js';

const BASE_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 30_000;

@Injectable()
export default class MqttBrokerAdapter implements IMqttBroker {
  private readonly logger = new Logger(MqttBrokerAdapter.name);
  private client?: MqttClient;
  private closing = false;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private reconnectAttempt = 0;

  constructor(@Inject(CONFIG_SERVICE) private readonly config: IConfig) {}

  async connect(): Promise<void> {
    const settings = this.config.getMqtt();
    if (!settings.enabled || !settings.url || this.closing) {
      return;
    }

    const password = this.resolvePassword(
      settings.passwordFile,
      settings.password,
    );
    const ca = settings.caFile ? readFileSync(settings.caFile) : undefined;
    const clientId = `${settings.clientIdPrefix}_${randomUUID().slice(0, 8)}`;

    await this.attemptConnect(settings.url, {
      protocolVersion: 4,
      clientId,
      username: settings.username,
      ...(password !== undefined ? { password } : {}),
      ...(ca !== undefined ? { ca } : {}),
      clean: true,
      connectTimeout: 5000,
      reconnectPeriod: 0,
    });
  }

  isConnected(): boolean {
    return Boolean(this.client?.connected);
  }

  async publish(message: OutboundMqttMessage): Promise<void> {
    if (!this.client || !this.client.connected) {
      throw new Error('MQTT broker is not connected');
    }
    await new Promise<void>((resolve, reject) => {
      this.client?.publish(
        message.topic,
        message.payload,
        { qos: message.qos, retain: false },
        (err) => {
          if (err) reject(err);
          else resolve();
        },
      );
    });
  }

  async close(timeoutMs: number): Promise<void> {
    this.closing = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    const client = this.client;
    if (!client) return;

    await new Promise<void>((resolve) => {
      let done = false;
      const finish = (): void => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        client.end(true, {}, finish);
      }, timeoutMs);
      client.end(false, {}, finish);
    });
    this.client = undefined;
  }

  private resolvePassword(
    passwordFile?: string,
    inlinePassword?: string,
  ): string | undefined {
    if (passwordFile) {
      return readFileSync(passwordFile, 'utf8').trimEnd();
    }
    return inlinePassword;
  }

  private attemptConnect(url: string, options: IClientOptions): Promise<void> {
    return new Promise((resolve) => {
      if (this.closing) {
        resolve();
        return;
      }
      const client = mqtt.connect(url, options);
      this.client = client;
      let initialSettled = false;

      const finishInitial = (): void => {
        if (initialSettled) return;
        initialSettled = true;
        resolve();
      };

      client.on('connect', () => {
        this.reconnectAttempt = 0;
        this.logger.log(`Connected to MQTT broker at ${url}`);
        finishInitial();
      });

      client.on('error', (error: unknown) => {
        this.logger.warn(`MQTT connection error: ${describeError(error)}`);
      });

      client.on('close', () => {
        finishInitial();
        if (!this.closing) {
          this.scheduleReconnect(url, options);
        }
      });
    });
  }

  private scheduleReconnect(url: string, options: IClientOptions): void {
    if (this.closing || this.reconnectTimer) return;
    const exp = Math.min(
      MAX_BACKOFF_MS,
      BASE_BACKOFF_MS * 2 ** this.reconnectAttempt,
    );
    const jitter = Math.floor(Math.random() * 250);
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (!this.closing) {
        void this.attemptConnect(url, options);
      }
    }, exp + jitter);
    this.reconnectTimer.unref();
  }
}
