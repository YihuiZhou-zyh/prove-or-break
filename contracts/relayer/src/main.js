// Required: CHAIN_ID (945 or 31337), RPC_URL, GATEWAY_ADDRESS, and the key of an account that holds the
// RELAYER role, as RELAYER_KEY_FILE (mode 0600) or RELAYER_PRIVATE_KEY.
// Usual extras: CORS_ORIGINS (comma-separated), DB_PATH, PORT (8945). Everything else: src/config.js.
import { loadConfig } from './config.js';
import { createLogger } from './log.js';
import { startApp } from './app.js';

const log = createLogger();
try {
  const app = await startApp({ config: loadConfig(), log });
  let stopping = false;
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      app.stop().then(() => process.exit(0), () => process.exit(1));
    });
  }
} catch (e) {
  // Our own start-up errors are plain Error objects without secrets. viem errors carry the RPC URL.
  log.error('start_failed', { reason: e.constructor === Error ? e.message : e.name });
  process.exit(1);
}
