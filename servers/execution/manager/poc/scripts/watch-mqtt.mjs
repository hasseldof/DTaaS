import mqtt from 'mqtt';
import { getConfig } from './_lib.mjs';

const cfg = getConfig();
const topic = `${cfg.mqttTopicPrefix}/#`;

const client = mqtt.connect(cfg.mqttUrl, {
  username: cfg.mqttUser,
  password: cfg.mqttPass,
  clean: true,
});

client.on('connect', () => {
  console.log(`Connected to ${cfg.mqttUrl} — subscribed to ${topic}`);
  client.subscribe(topic, { qos: 1 }, (err) => {
    if (err) {
      console.error('Subscribe failed:', err.message);
      process.exit(1);
    }
  });
});

client.on('message', (msgTopic, payload) => {
  const ts = new Date().toISOString();
  const raw = payload.toString('utf8');
  try {
    const parsed = JSON.parse(raw);
    console.log(`\n[${ts}] ${msgTopic}`);
    console.log(JSON.stringify(parsed, null, 2));
  } catch {
    console.log(`\n[${ts}] ${msgTopic}\n${raw}`);
  }
});

client.on('error', (err) => {
  console.error('MQTT error:', err.message);
});

process.on('SIGINT', () => {
  client.end(true, () => process.exit(0));
});
