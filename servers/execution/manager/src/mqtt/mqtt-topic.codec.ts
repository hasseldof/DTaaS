export const MQTT_SEGMENT_REGEX = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export function validateSegment(value: string): boolean {
  return MQTT_SEGMENT_REGEX.test(value);
}

export function validateTopicPrefix(prefix: string): boolean {
  const segments = prefix.split('/');
  return segments.length > 0 && segments.every(validateSegment);
}

export function buildExecutionEventTopic(
  prefix: string,
  ownerId: string,
  executionId: string,
): string | null {
  if (!validateTopicPrefix(prefix)) return null;
  if (!validateSegment(ownerId)) return null;
  if (!validateSegment(executionId)) return null;
  return `${prefix}/personal/${ownerId}/executions/${executionId}`;
}
