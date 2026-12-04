import { Inject, Injectable, Logger } from '@nestjs/common';
import { CLOCK_TOKEN, type IClock } from '../common/utils/clock.js';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import type {
  ExecutionDomainEvent,
  IExecutionEventPublisher,
} from './interfaces/execution-event-publisher.interface.js';
import type { IMqttBroker } from './interfaces/mqtt-broker.interface.js';
import { buildExecutionEventTopic } from './mqtt-topic.codec.js';
import { MQTT_BROKER } from './mqtt.tokens.js';

function serializeEventPayload(event: ExecutionDomainEvent): string {
  const base = {
    schemaVersion: '1',
    eventId: event.eventId,
    eventType: event.eventType,
    executionId: event.executionId,
    dtId: event.dtId,
    status: event.status,
    occurredAt: event.occurredAt,
  };

  if (event.eventType === 'execution.status_changed') {
    return JSON.stringify({
      ...base,
      previousStatus: event.previousStatus,
      outcome: event.outcome,
    });
  }
  if (event.eventType === 'execution.save_updated') {
    return JSON.stringify({
      ...base,
      save: event.save,
    });
  }
  return JSON.stringify({
    ...base,
    reachability: event.reachability,
  });
}

@Injectable()
export default class MqttEventPublisher implements IExecutionEventPublisher {
  private readonly logger = new Logger(MqttEventPublisher.name);

  constructor(
    @Inject(MQTT_BROKER) private readonly broker: IMqttBroker,
    @Inject(CONFIG_SERVICE) private readonly config: IConfig,
    @Inject(CLOCK_TOKEN) private readonly clock: IClock,
  ) {}

  async publish(event: ExecutionDomainEvent): Promise<void> {
    const settings = this.config.getMqtt();
    if (!settings.enabled) return;

    const occurredMs = Date.parse(event.occurredAt);
    const maxAgeMs = settings.eventMaxAgeSec * 1000;
    if (
      !Number.isNaN(occurredMs) &&
      this.clock.now().getTime() - occurredMs > maxAgeMs
    ) {
      this.logger.warn(
        `Dropping stale MQTT event ${event.eventId} (${event.eventType}) for execution ${event.executionId}`,
      );
      return;
    }

    const topic = buildExecutionEventTopic(
      settings.topicPrefix,
      event.ownerId,
      event.executionId,
    );
    if (topic === null) {
      this.logger.warn(
        `Skipping MQTT publish for execution ${event.executionId}: non-conforming topic segment`,
      );
      return;
    }

    await this.broker.publish({
      topic,
      payload: serializeEventPayload(event),
      qos: 1,
      retain: false,
    });
  }
}
