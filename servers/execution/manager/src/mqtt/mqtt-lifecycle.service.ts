import {
  Inject,
  Injectable,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import type { IMqttBroker } from './interfaces/mqtt-broker.interface.js';
import { MQTT_BROKER } from './mqtt.tokens.js';

@Injectable()
export default class MqttLifecycleService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  constructor(
    @Inject(MQTT_BROKER) private readonly broker: IMqttBroker,
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
  ) {}

  onApplicationBootstrap(): void {
    void this.broker.connect();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.broker.close(this.config.getMqtt().shutdownTimeoutMs);
  }
}
