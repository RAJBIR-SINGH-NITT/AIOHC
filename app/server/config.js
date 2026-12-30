import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function loadConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  const testMode = env.TEST_MODE ? env.TEST_MODE === '1' : !production;
  const dataDir = env.DATA_DIR || path.join(APP_DIR, 'data');
  let key = env.APP_KEY;

  if (production) {
    if (!env.DATABASE_URL) throw new Error('DATABASE_URL is required in production.');
    if (!key) throw new Error('APP_KEY is required in production. Create one with: openssl rand -base64 32');
    if (testMode && !(env.ADMIN_PASSCODE?.length >= 8)) throw new Error('ADMIN_PASSCODE with at least 8 characters is required, because anyone can open a hosted test version.');
    if (!testMode) {
      // Never fall back to showing codes on screen when real patients could sign in.
      throw new Error('No SMS provider is connected yet, so real sign-in codes cannot be sent. Set TEST_MODE=1 to run with made-up data only.');
    }
  } else if (!key) {
    const file = path.join(dataDir, 'app-key.txt');
    mkdirSync(dataDir, { recursive: true });
    if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('base64'), { mode: 0o600 });
    key = readFileSync(file, 'utf8').trim();
  }
  if (Buffer.from(key, 'base64').length !== 32) throw new Error('APP_KEY must be 32 bytes in base64.');

  return {
    production, testMode, key,
    port: Number(env.PORT) || 3000,
    host: env.HOST || (production ? '0.0.0.0' : '127.0.0.1'),
    databaseUrl: env.DATABASE_URL || null,
    pgliteDir: path.join(dataDir, 'db'),
    adminPasscode: env.ADMIN_PASSCODE || null,
    trustProxy: env.TRUST_PROXY === '1',
  };
}
