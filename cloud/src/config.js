import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

/**
 * Load environment variables from repo root .env (or cwd .env) if present,
 * without overwriting variables already injected by the process environment.
 */
export function loadEnvFiles() {
  const candidates = [
    path.join(REPO_ROOT, '.env'),
    path.join(process.cwd(), '.env'),
  ];
  for (const envPath of candidates) {
    if (fs.existsSync(envPath)) {
      dotenv.config({ path: envPath, override: false });
      break;
    }
  }
}

/**
 * Build an explicit, validated runtime configuration object from env vars.
 * Never logs or exposes raw secrets in error messages.
 */
export function loadConfig(env = process.env) {
  loadEnvFiles();
  const src = env === process.env ? process.env : env;

  const dbHost = src.DB_HOST || 'localhost';
  const dbPort = Number(src.DB_PORT || 5432);
  const dbName = src.DB_NAME || 'energy';
  const dbUser = src.DB_USER || 'energy';
  const dbPassword = src.DB_PASSWORD || '';
  const databaseUrl = src.DATABASE_URL || '';

  return {
    nodeEnv: src.NODE_ENV || 'development',
    deviceId: src.DEVICE_ID || 'pi-home-01',
    apiPort: Number(src.API_PORT || src.PORT || 3000),
    apiToken: src.API_TOKEN || '',
    corsOrigin: src.CORS_ORIGIN || '*',
    mqtt: {
      url: src.MQTT_URL || `mqtt://${src.MQTT_HOST || 'localhost'}:${src.MQTT_PORT || 1883}`,
      host: src.MQTT_HOST || 'localhost',
      port: Number(src.MQTT_PORT || 1883),
      username: src.MQTT_USERNAME || undefined,
      password: src.MQTT_PASSWORD || undefined,
    },
    db: {
      connectionString: databaseUrl || undefined,
      host: dbHost,
      port: dbPort,
      database: dbName,
      user: dbUser,
      password: dbPassword,
      ssl: src.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
    },
    offlineTimeoutMs: Number(src.DEVICE_OFFLINE_TIMEOUT_S || 15) * 1000,
    pingIntervalMs: Number(src.PING_INTERVAL_S || 10) * 1000,
  };
}
