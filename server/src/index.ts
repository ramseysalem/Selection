/**
 * API server entry point: startup tasks, listen, graceful shutdown.
 * (The Express app itself lives in app.ts so tests can mount it without listening.)
 */
import './env';
import type { Server } from 'http';
import pool from './db/connection';
import { createApp } from './app';
import { userStore } from './models/UserPG';
import { savedOutfitStore } from './models/SavedOutfitPG';
import { accountSecurity } from './utils/accountSecurity';
import { emailService, validateEmailConfiguration } from './utils/emailService';
import { closeRedis, getRedis } from './lib/redis';
import { closeQueue } from './lib/queue';

// Refuse to start without strong, distinct JWT secrets (a missing/weak secret means forgeable tokens).
for (const name of ['JWT_SECRET', 'JWT_SECRET_REFRESH']) {
  const v = process.env[name] || '';
  if (!v || (process.env.NODE_ENV === 'production' && v.length < 32)) {
    console.error(`❌ ${name} is missing${v ? ' or shorter than 32 characters' : ''}; refusing to start`);
    process.exit(1);
  }
}
if (process.env.JWT_SECRET === process.env.JWT_SECRET_REFRESH) {
  console.error('❌ JWT_SECRET and JWT_SECRET_REFRESH must differ (otherwise refresh tokens work as access tokens)');
  process.exit(1);
}

const app = createApp();
const PORT = Number(process.env.PORT || 3000);
let cleanupTimer: NodeJS.Timeout | undefined;

async function startupTasks() {
  await pool.query('SELECT NOW()');
  console.log('✅ Database connected');

  if (process.env.RUN_MIGRATIONS_ON_START === 'true') {
    const { runMigrations } = await import('./db/migrate');
    await runMigrations();
  }

  // Legacy ad-hoc table creation (kept working; new tables live in server/migrations).
  await savedOutfitStore.initializeTables();
  await accountSecurity.initializeTables();
  await emailService.initializeTables();
  if (process.env.NODE_ENV !== 'production') await userStore.createDefaultUser();

  const emailConfig = validateEmailConfiguration();
  if (emailConfig.isValid) console.log(`📧 [EMAIL] Provider configured: ${emailConfig.provider}`);
  else console.warn(`⚠️ [EMAIL] ${emailConfig.provider} misconfigured (${emailConfig.errors.join(', ')}); logging emails to console`);

  getRedis(); // connect eagerly so the first rate-limited request doesn't race the handshake

  cleanupTimer = setInterval(async () => {
    try {
      await accountSecurity.cleanup();
      await emailService.cleanup();
    } catch (error) {
      console.error('Cleanup task failed:', error);
    }
  }, 6 * 60 * 60 * 1000);
  cleanupTimer.unref();
}

const server: Server = app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
  startupTasks().catch(error => console.error('❌ Startup tasks failed:', error));
});
// Keep-alive must outlive the load balancer's idle timeout or the LB will reuse dead sockets.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[shutdown] ${signal} received: draining connections`);
  const force = setTimeout(() => {
    console.error('[shutdown] timed out after 25s, forcing exit');
    process.exit(1);
  }, 25_000);
  force.unref();

  // 1. Stop accepting new connections; in-flight requests finish. Idle keep-alive sockets are closed now.
  await new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeIdleConnections?.();
  });
  if (cleanupTimer) clearInterval(cleanupTimer);
  // 2. Release shared resources.
  await closeQueue().catch(() => undefined);
  await closeRedis().catch(() => undefined);
  await pool.end().catch(() => undefined);
  console.log('[shutdown] clean exit');
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
