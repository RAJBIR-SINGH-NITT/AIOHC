import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { makeKeyring } from './crypto.js';
import { makeSms } from './sms.js';
import { prepare } from './seed.js';
import { buildApp } from './app.js';

const config = loadConfig();
const ctx = { config, keys: makeKeyring(config.key), sms: makeSms(config), db: await openDb(config) };
await prepare(ctx);
const app = await buildApp(ctx);
await app.listen({ port: config.port, host: config.host });
console.log(`HealthAdda is running at http://localhost:${config.port}${config.testMode ? '  (TEST MODE: use made-up data only)' : ''}`);

for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, async () => { await app.close(); await ctx.db.close(); process.exit(0); });
