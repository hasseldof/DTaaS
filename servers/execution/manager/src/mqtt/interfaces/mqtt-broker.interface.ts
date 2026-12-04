export type MqttQos = 0 | 1;

export interface OutboundMqttMessage {
  readonly topic: string;
  readonly payload: Buffer | string;
  readonly qos: MqttQos;
  readonly retain: false;
}

export interface IMqttBroker {
  connect(): Promise<void>;
  publish(message: OutboundMqttMessage): Promise<void>;
  isConnected(): boolean;
  close(timeoutMs: number): Promise<void>;
}
