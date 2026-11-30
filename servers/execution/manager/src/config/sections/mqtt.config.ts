import { z } from 'zod';
import type { SectionEnvMap } from '../config.parsers.js';

const TOPIC_SEGMENT_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function isValidTopicPrefix(prefix: string): boolean {
  const segments = prefix.split('/');
  return (
    segments.length > 0 &&
    segments.every((segment) => TOPIC_SEGMENT_REGEX.test(segment))
  );
}

function hasUrlCredentials(rawUrl: string): boolean {
  const parsed = new URL(rawUrl);
  return parsed.username !== '' || parsed.password !== '';
}

export const mqttConfigSchema = z
  .object({
    enabled: z.boolean().default(true),
    url: z.string().url().optional(),
    username: z.string().trim().min(1).default('dtaas_execution_manager'),
    passwordFile: z.string().trim().min(1).optional(),
    password: z.string().min(1).optional(),
    caFile: z.string().trim().min(1).optional(),
    clientIdPrefix: z.string().trim().min(1).default('dtaas_execution_manager'),
    topicPrefix: z.string().trim().min(1).default('dtaas/execution-manager'),
    eventMaxAgeSec: z.coerce.number().int().min(60).default(86400),
    shutdownTimeoutMs: z.coerce.number().int().min(100).default(3000),
  })
  .strict()
  .superRefine((cfg, ctx) => {
    if (cfg.enabled && !cfg.url) {
      ctx.addIssue({
        code: 'custom',
        path: ['url'],
        message: 'mqtt.url is required when mqtt.enabled is true',
      });
    }
    if (cfg.url && hasUrlCredentials(cfg.url)) {
      ctx.addIssue({
        code: 'custom',
        path: ['url'],
        message: 'mqtt.url must not contain embedded credentials',
      });
    }
    if (!isValidTopicPrefix(cfg.topicPrefix)) {
      ctx.addIssue({
        code: 'custom',
        path: ['topicPrefix'],
        message:
          'mqtt.topicPrefix segments must match ^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$',
      });
    }
  });

export type MqttSettings = Readonly<z.infer<typeof mqttConfigSchema>>;

export const MQTT_ENV: SectionEnvMap<MqttSettings> = {
  enabled: { env: 'EXECUTION_MANAGER_MQTT_ENABLED', kind: 'boolean' },
  url: 'EXECUTION_MANAGER_MQTT_URL',
  username: 'EXECUTION_MANAGER_MQTT_USERNAME',
  passwordFile: 'EXECUTION_MANAGER_MQTT_PASSWORD_FILE',
  password: 'EXECUTION_MANAGER_MQTT_PASSWORD',
  caFile: 'EXECUTION_MANAGER_MQTT_CA_FILE',
  clientIdPrefix: 'EXECUTION_MANAGER_MQTT_CLIENT_ID_PREFIX',
  topicPrefix: 'EXECUTION_MANAGER_MQTT_TOPIC_PREFIX',
  eventMaxAgeSec: 'EXECUTION_MANAGER_MQTT_EVENT_MAX_AGE_SEC',
  shutdownTimeoutMs: 'EXECUTION_MANAGER_MQTT_SHUTDOWN_TIMEOUT_MS',
};
