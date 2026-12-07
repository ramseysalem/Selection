/**
 * Load .env before anything else reads process.env. Import this FIRST in every entry point
 * (index.ts, worker.ts): ES imports are hoisted, so calling dotenv.config() in the entry file's body
 * runs after modules that read env at import time (Redis client, rate limiters, DB pool).
 */
import { config } from 'dotenv';

config();
