#!/usr/bin/env node

const SerialPort = require('serialport');
const mqtt = require('mqtt');

const CONFIG = {
  serialPort: process.env.SERIAL_PORT || '/dev/ttyUSB0',
  mqttHost: process.env.MQTT_HOST || '127.0.0.1',
  mqttPort: parseInt(process.env.MQTT_PORT) || 1883,
  mqttTopic: process.env.MQTT_TOPIC || 'autoterm/air2d',
  pollInterval: 2000
};

console.log('[Autoterm] Start mit:', CONFIG);

let mqttClient = null;
let port = null;
let buffer = Buffer.alloc(0);

const STATUS_OPTIONS = {
  '0.1': 'Standby',
  '1.0': 'Flammensensor kühlen',
  '1.1': 'Belüftung',
  '2.0': 'Glühkerze aufwärmen',
  '2.1': 'Zündvorbereitung',
  '2.2': 'Zündung',
  '2.3': 'Zündung 2',
  '2.4': 'Brennkammer erhitzen',
  '3.0': 'Heizvorgang',
  '3.35': 'Nur Ventilator',
  '3.4': 'Abkühlung',
  '3.5': 'Temperaturüberwachung',
  '4.0': 'Abschaltung'
};

const MESSAGE_IDS = {
  0x01: 'heat',
  0x02: 'settings',
  0x03: 'off',
  0x06: 'version',
  0x0F: 'status',
  0x11: 'temperature'
};

function setupMqtt() {
  mqttClient = mqtt.connect(`mqtt://${CONFIG.mqttHost}:${CONFIG.mqttPort}`);

  mqttClient.on('connect', () => {
    console.log('[MQTT] Verbunden');
    mqttClient.subscribe(`${CONFIG.mqttTopic}/#`);
  });

  mqttClient.on('error', (err) => {
    console.error('[MQTT] Fehler:', err.message);
  });
}

function setupSerial() {
  port = new SerialPort({
    path: CONFIG.serialPort,
    baudRate: 9600
  });

  port.on('open', () => {
    console.log(`[Serial] Verbunden zu ${CONFIG.serialPort}`);

    // Starte Polling
    setInterval(requestStatus, CONFIG.pollInterval);
  });

  port.on('data', (data) => {
    buffer = Buffer.concat([buffer, data]);
    processBuffer();
  });

  port.on('error', (err) => {
    console.error('[Serial] Fehler:', err.message);
  });
}

function processBuffer() {
  while (buffer.length >= 5) {
    if (buffer[0] !== 0xAA) {
      buffer = buffer.slice(1);
      continue;
    }

    const length = buffer[2];
    const totalLength = 5 + length + 2;

    if (buffer.length < totalLength) break;

    const message = buffer.slice(0, totalLength);
    buffer = buffer.slice(totalLength);

    processMessage(message);
  }
}

function processMessage(buffer) {
  try {
    const msgId = buffer[4];
    const payload = buffer.slice(5, -2);
    const msgName = MESSAGE_IDS[msgId];

    if (msgName === 'status' && payload.length >= 15) {
      const code = `${payload[0]}.${payload[1]}`;
      const data = {
        status_code: code,
        status: STATUS_OPTIONS[code] || 'unbekannt',
        temperature_intake: payload.readInt8(3),
        temperature_sensor: payload.readInt8(4),
        voltage: payload[6] / 10,
        temperature_heat_exchanger: payload[8] - 15,
        fan_rpm_specified: payload[11] * 60,
        fan_rpm_actual: payload[12] * 60,
        frequency_fuel_pump: payload[14] / 100
      };

      if (mqttClient) {
        mqttClient.publish(`${CONFIG.mqttTopic}/status`, JSON.stringify(data));
      }
    }
  } catch (e) {
    console.error('[Process] Fehler:', e.message);
  }
}

function requestStatus() {
  if (!port) return;
  const header = Buffer.from([0xAA, 0x03, 0x00, 0x00, 0x0F]);
  const checksum = calcChecksum(header);
  port.write(Buffer.concat([header, checksum]));
}

function calcChecksum(data) {
  let crc = 0xFFFF;
  for (let i = 0; i < data.length; i++) {
    crc ^= data[i];
    for (let j = 0; j < 8; j++) {
      const odd = crc & 0x0001;
      crc >>= 1;
      if (odd) crc ^= 0xA001;
    }
  }
  return Buffer.from([(crc >> 8) & 0xFF, crc & 0xFF]);
}

// Start
setupMqtt();
setupSerial();

process.on('SIGTERM', () => {
  console.log('[Shutdown] Fahre herunter...');
  if (mqttClient) mqttClient.end();
  if (port) port.close();
  process.exit(0);
});
