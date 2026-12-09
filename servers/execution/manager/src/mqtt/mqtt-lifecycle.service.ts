import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { describeError } from '../common/errors/app.error.js';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import type { IMqttBroker } from './interfaces/mqtt-broker.interface.js';
import { MQTT_BROKER } from './mqtt.tokens.js';

@Injectable()
export default class MqttLifecycleService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(MqttLifecycleService.name);

  constructor(
    @Inject(MQTT_BROKER) private readonly broker: IMqttBroker,
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
  ) {}

  // connect() resolves when the broker is unreachable and retries in the background;
  // it rejects only when the connection settings cannot be loaded, which fails startup.
  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.broker.connect();
    } catch (error: unknown) {
      this.logger.error(
        `MQTT connection settings could not be loaded: ${describeError(error)}`,
      );
      throw error;
    }
  }

  async onApplicationShutdown(): Promise<void> {
    await this.broker.close(this.config.getMqtt().shutdownTimeoutMs);
  }
}
