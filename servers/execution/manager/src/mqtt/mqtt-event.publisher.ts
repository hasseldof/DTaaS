import { Inject, Injectable, Logger } from '@nestjs/common';
import { CLOCK_TOKEN, type IClock } from '../common/utils/clock.js';
import { CONFIG_SERVICE, type IConfig } from '../config/config.interface.js';
import type {
  ExecutionDomainEvent,
  IExecutionEventPublisher,
  SerializedExecutionEvent,
} from './interfaces/execution-event-publisher.interface.js';
import type { IMqttBroker } from './interfaces/mqtt-broker.interface.js';
import { buildExecutionEventTopic } from './mqtt-topic.codec.js';
import { MQTT_BROKER } from './mqtt.tokens.js';

export function serializeExecutionEvent(
  event: ExecutionDomainEvent,
): SerializedExecutionEvent {
  const base = {
    schemaVersion: '1' as const,
    eventId: event.eventId,
    executionId: event.executionId,
    dtId: event.dtId,
    status: event.status,
    occurredAt: event.occurredAt.toISOString(),
  };

  if (event.eventType === 'execution.status_changed') {
    return {
      ...base,
      eventType: event.eventType,
      previousStatus: event.previousStatus,
      outcome: event.outcome
        ? {
            reason: event.outcome.reason,
            detail: event.outcome.detail,
            exitCode: event.outcome.exitCode,
            at: event.outcome.at.toISOString(),
          }
        : null,
    };
  }
  if (event.eventType === 'execution.save_updated') {
    return {
      ...base,
      eventType: event.eventType,
      save: {
        actionId: event.save.actionId,
        status: event.save.status,
        exitCode: event.save.exitCode,
        failureReason: event.save.failureReason,
        startedAt: event.save.startedAt
          ? event.save.startedAt.toISOString()
          : null,
        finishedAt: event.save.finishedAt
          ? event.save.finishedAt.toISOString()
          : null,
      },
    };
  }
  return {
    ...base,
    eventType: event.eventType,
    reachability: {
      isReachable: event.reachability.isReachable,
      lastObservedAt: event.reachability.lastObservedAt
        ? event.reachability.lastObservedAt.toISOString()
        : null,
      unreachableSince: event.reachability.unreachableSince
        ? event.reachability.unreachableSince.toISOString()
        : null,
      lastAttemptAt: event.reachability.lastAttemptAt.toISOString(),
    },
  };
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

    const maxAgeMs = settings.eventMaxAgeSec * 1000;
    if (this.clock.now().getTime() - event.occurredAt.getTime() > maxAgeMs) {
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
      payload: JSON.stringify(serializeExecutionEvent(event)),
      qos: 1,
      retain: false,
    });
  }
}
