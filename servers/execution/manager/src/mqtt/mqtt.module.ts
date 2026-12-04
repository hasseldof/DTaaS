import { Module } from '@nestjs/common';
import MqttBrokerAdapter from './mqtt-broker.adapter.js';
import MqttEventPublisher from './mqtt-event.publisher.js';
import MqttLifecycleService from './mqtt-lifecycle.service.js';
import { EXECUTION_EVENT_PUBLISHER, MQTT_BROKER } from './mqtt.tokens.js';

@Module({
  providers: [
    MqttBrokerAdapter,
    {
      provide: MQTT_BROKER,
      useExisting: MqttBrokerAdapter,
    },
    MqttEventPublisher,
    {
      provide: EXECUTION_EVENT_PUBLISHER,
      useExisting: MqttEventPublisher,
    },
    MqttLifecycleService,
  ],
  exports: [MQTT_BROKER, EXECUTION_EVENT_PUBLISHER],
})
export default class MqttModule {}
