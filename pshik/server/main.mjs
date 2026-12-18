import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { loadEnvFile } from 'node:process';
import { ethers } from 'ethers';
import ganache from 'ganache';
import { compile } from '../scripts/compile.mjs';
import { integration } from '../scripts/integration.mjs';
import { connectDb } from './db.mjs';
import { agentLedger } from '../scripts/agents/ledger.mjs';
import { buildHttp } from './http.mjs';
import { managementDb } from './management-db.mjs';
import { bootstrapConfiguredAdmin } from './admin-auth.mjs';
import { shopPayments } from './shop-payments.mjs';
import { managedEvents, programDefinition } from './managed-events.mjs';
import { importLegacy, loadChainIdentity, readLegacy } from './legacy.mjs';

const envFile = fileURLToPath(new URL('../.env', import.meta.url));
if (fs.existsSync(envFile)) loadEnvFile(envFile);

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL('../dist/', import.meta.url));
if (!fs.existsSync(path.join(root, 'index.html'))) throw Error('Сначала выполните pnpm build');
const data = path.resolve(process.env.PSH_LOCAL_DATA || path.join(process.env.LOCALAPPDATA || os.homedir(), 'PshikLocalV2'));
const port = Number(process.env.PORT || 4184);
const origin = process.env.PSH_PUBLIC_ORIGIN || 'http://127.0.0.1:' + port;
const listenHost = process.env.PSH_LISTEN || '127.0.0.1';
const demoSeed = process.env.PSH_DEMO_SEED === '1';
const seed = demoSeed ? require('../scripts/demo-seed.cjs') : require('../scripts/seed.cjs');
const attendance = require('../scripts/attendance.cjs');
const artifact = await compile();
const db = await connectDb();
const { repo } = db;
const management = managementDb(db.pool);
let provider;
let server;

try {
  await bootstrapConfiguredAdmin(management);
  fs.mkdirSync(data, { recursive: true, mode: 0o700 });
  const imported = await repo.getSetting('legacy_imported');
  const hasIdentity = fs.existsSync(path.join(data, 'chain-identity.json'));
  const legacy = !imported || !hasIdentity ? readLegacy(data) : undefined;
  const ledgerDir = path.join(data, 'ledger');
  const hasLedger = fs.existsSync(ledgerDir) && fs.readdirSync(ledgerDir).length > 0;
  if (legacy?.meta && !hasLedger) throw Error('Для импорта kv.json нужен соответствующий каталог ledger');
  const storedMode = await repo.getSetting('network_mode');
  const hasSavedChain = hasIdentity || hasLedger || Boolean(legacy?.meta);
  // Old installations predate network_mode. Keep their on-chain IDs for receipts,
  // but never publish the demo inventory into a clean or upgraded ledger.
  const legacyCatalog = !demoSeed && (storedMode === 'legacy' || storedMode === 'demo' || (!storedMode && hasSavedChain));
  if (demoSeed && storedMode && storedMode !== 'demo') {
    throw Error('Для тестовых данных нужна отдельная база и каталог Ganache.');
  }
  const mode = demoSeed ? 'demo' : legacyCatalog ? 'legacy' : 'clean';
  const config = loadChainIdentity(data, legacy, artifact);
  await importLegacy(repo, legacy);
  const chainMeta = await repo.getSetting('meta');
  const bootstrapping = await repo.getSetting('chain_bootstrap');
  const initialized = await repo.getSetting('chain_ready') || Boolean(chainMeta && !bootstrapping);
  if (!chainMeta && !bootstrapping && hasLedger) throw Error('Для существующего ledger нужны данные Пшика в PostgreSQL или исходный kv.json');
  if (initialized && !hasLedger) throw Error('PostgreSQL содержит данные сети. Восстановите соответствующий каталог ledger');
  if (!initialized && !bootstrapping) await repo.setSetting('chain_bootstrap', true);
  provider = ganache.provider({
    database: { dbPath: ledgerDir },
    logging: { quiet: true },
    wallet: { mnemonic: config.mnemonic, totalAccounts: 8 },
    chain: { chainId: 734903, networkId: 734903, hardfork: 'berlin', time: new Date(config.time) },
    miner: { defaultGasPrice: 0, timestampIncrement: 1 },
  });
  const net = require('../scripts/network.cjs').create({
    ethers, artifact, store: repo.store, origin, mnemonic: config.mnemonic, seed,
    legacyCatalog: legacyCatalog ? require('../scripts/demo-seed.cjs') : undefined,
    attendance, managedPrograms: async () => (await management.listEventPrograms()).map((event) => programDefinition(event, attendance)),
    historyOrders: management.ordersByPaymentHashes,
    request: (method, params) => provider.request({ method, params }),
  });
  if (initialized && await provider.request({ method: 'eth_getCode', params: [net.address, 'latest'] }) === '0x') {
    throw Error('В текущем ledger отсутствует сохранённый LeafEconomy');
  }
  await net.ensureSetup();
  await net.ensureShopPartner();
  await repo.setSetting('network_mode', mode);
  if (!initialized) await repo.setSetting('chain_ready', true);
  const ledger = agentLedger(net, provider);
  const core = integration({ repo, net, seed, ledger, provider, data:management });
  const payments = shopPayments(management, net);
  const events = managedEvents({ data: management, repo, net, core, attendance, seedCount: seed.programs.length });
  server = await buildHttp({ ledger, repo, data: management, payments, events, net, core, root, origin, listenHost, port,
    logger: { level: process.env.LOG_LEVEL || 'warn' } });
  await server.app.listen({ port, host: listenHost });

  const running = new Set();
  function periodic(action, time) {
    let active = false;
    const run = () => {
      if (active) return;
      active = true;
      const task = Promise.resolve().then(action)
        .catch((error) => server.app.log.error({ err: error }, 'Фоновая операция Пшика не завершилась'))
        .finally(() => { active = false; running.delete(task); });
      running.add(task);
    };
    run();
    return setInterval(run, time);
  }

  const timers = [
    periodic(core.runReview, 1000),
    periodic(() => server.enqueue(() => core.recoverPayouts((error, id) => server.app.log.warn({ err: error, id }, 'Выплата ожидает сверки'))), 15000),
    periodic(() => server.enqueue(() => core.reconcileClaims((_error,id) =>
      server.app.log.warn({id}, 'Повторная сверка обращения отложена'))), 15000),
    periodic(repo.purgeExpiredLogin, 60000),
    periodic(management.purgeExpired, 60000),
    periodic(() => server.enqueue(payments.recover), 5000),
    periodic(() => server.enqueue(events.recover), 5000),
  ];
  console.log('Пшик: ' + origin + '\nДанные блокчейна: ' + data + '\nПрава администратора: node scripts/admin.mjs grant ЛОГИН');

  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    timers.forEach(clearInterval);
    await server.app.close();
    await Promise.allSettled(running);
    await server.drain();
    await provider.disconnect();
    await db.close();
    if (process.connected) process.disconnect();
  }
  const shutdown = () => stop().catch((error) => {
    server.app.log.error({ err: error }, 'Ошибка остановки Пшика');
    process.exitCode = 1;
  });
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  process.on('message', (message) => { if (message === 'shutdown') shutdown(); });
} catch (error) {
  if (server) await server.app.close();
  if (provider) await provider.disconnect();
  await db.close();
  throw error;
}
