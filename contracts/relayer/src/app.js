import { createChain, assertChain } from './chain.js';
import { createGateway, loadAddresses } from './gateway.js';
import { createServer } from './server.js';
import { createService } from './service.js';
import { Engine } from './engine.js';
import { Store } from './store.js';

const RETENTION_MS = 30 * 86_400_000;

/** Starts everything in the safe order: verify the chain, lock the database, reconcile, then listen. */
export async function startApp({ config, log }) {
  const relayer = config.account.address;
  const chain = createChain({ rpcUrl: config.rpcUrl, address: relayer, timeoutMs: config.rpcTimeoutMs });
  await assertChain(chain, config.chainId);
  const addresses = await loadAddresses(chain.client, config.gateway);
  const gateway = createGateway({ chain, addresses, chainId: config.chainId, relayer, config });
  await gateway.verifySetup();

  const store = new Store(config.dbPath, { ipSecret: config.ipSecret });
  let engine;
  try {
    store.bind({ chainId: config.chainId, genesis: await chain.genesisHash(), gateway: config.gateway, relayer });
    engine = new Engine({ store, chain, gateway, account: config.account, config, log });
    const service = createService({ store, engine, gateway, chain, config, log });
    store.forgetOldIps(Number((await chain.head()).timestamp));
    await engine.start();
    const server = createServer({ service, config, log });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(config.port, config.host, resolve);
    });
    const tidy = async () => {
      store.prune(RETENTION_MS);
      store.forgetOldIps(Number((await chain.head()).timestamp));
    };
    const pruneTimer = setInterval(() => tidy().catch((e) => log.warn('tidy_failed', { error: e })), 600_000);
    pruneTimer.unref();
    log.info('listening', { host: config.host, port: server.address().port, relayer, chainId: config.chainId });
    return {
      port: server.address().port,
      async stop() {
        clearInterval(pruneTimer);
        const closed = new Promise((r) => server.close(r));
        server.closeIdleConnections();
        setTimeout(() => server.closeAllConnections(), 3_000).unref();
        await closed;
        await engine.stop();
        store.close();
      },
    };
  } catch (e) {
    await engine?.stop();
    store.close();
    throw e;
  }
}
