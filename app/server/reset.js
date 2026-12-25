import { rm } from 'node:fs/promises';
import { loadConfig } from './config.js';

const config = loadConfig();
if (config.databaseUrl) throw new Error('Reset only clears the local test database. It never touches DATABASE_URL.');
await rm(config.pgliteDir, { recursive: true, force: true });
console.log('Local test data cleared. Start the app again to create fresh sample data.');
