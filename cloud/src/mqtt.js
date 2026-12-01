import mqtt from 'mqtt';

/**
 * Extract device_id and channel suffix from topic `home/{id}/{channel}`.
 */
export function parseTopic(topic) {
  const parts = String(topic).split('/');
  if (parts.length !== 3 || parts[0] !== 'home') return null;
  return { deviceId: parts[1], channel: parts[2] };
}

/**
 * Create and manage the cloud MQTT client and topic subscriptions.
 */
export function createMqttService({
  config,
  log,
  onUp,
  onSync,
  onStatus,
  onCmdAck,
  onPong,
}) {
  const opts = {
    clientId: `wattscooking-cloud-${Math.random().toString(16).slice(2, 8)}`,
    clean: true,
    reconnectPeriod: 2000,
  };
  if (config.mqtt.username) {
    opts.username = config.mqtt.username;
    opts.password = config.mqtt.password;
  }

  const client = mqtt.connect(config.mqtt.url, opts);
  let connected = false;

  const handlers = {
    up: onUp,
    sync: onSync,
    status: onStatus,
    cmd_ack: onCmdAck,
    pong: onPong,
  };

  client.on('connect', () => {
    connected = true;
    log.info('MQTT connected', { host: config.mqtt.host, port: config.mqtt.port });
    client.subscribe(
      ['home/+/up', 'home/+/sync', 'home/+/status', 'home/+/cmd_ack', 'home/+/pong'],
      { qos: 1 },
      (err) => {
        if (err) {
          log.error('MQTT subscribe failed', { error: err });
        }
      },
    );
  });

  client.on('reconnect', () => {
    log.warn('MQTT reconnecting');
  });

  client.on('close', () => {
    connected = false;
  });

  client.on('error', (err) => {
    log.error('MQTT error', { error: err });
  });

  client.on('message', async (topic, payloadBuf) => {
    const parsed = parseTopic(topic);
    if (!parsed) return;
    let payload;
    try {
      payload = JSON.parse(payloadBuf.toString('utf8'));
    } catch {
      log.warn('Malformed JSON on MQTT topic', { topic });
      return;
    }

    const handler = handlers[parsed.channel];
    if (!handler) return;

    try {
      await handler(parsed.deviceId, payload);
    } catch (err) {
      log.error('Error handling MQTT message', { topic, error: err });
    }
  });

  return {
    client,
    isConnected: () => connected,
    publish: (topic, obj, options = { qos: 1 }) =>
      new Promise((resolve, reject) => {
        client.publish(topic, JSON.stringify(obj), options, (err) => {
          if (err) reject(err);
          else resolve();
        });
      }),
    close: () =>
      new Promise((resolve) => {
        client.end(false, {}, () => resolve());
      }),
  };
}
