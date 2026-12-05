/* ==========================================================================
   «Пшик» · узел учебной сети в Web Worker.
   Ganache (EVM) с базой в IndexedDB браузера: блоки и состояние контракта
   переживают перезагрузку страницы. Здесь же живут ключи учебных ролей
   (совет, организатор, партнёр, соседи) — это «сервер» демо, но в браузере.
   Ключ студента сюда не передаётся: приходят только подписанные операции.
   ========================================================================== */
'use strict';

const V = self.location.search || '';
importScripts('../vendor/ethers.umd.min.js' + V, '../vendor/ganache.min.js' + V, 'seed.js' + V, 'attendance.js' + V, 'network.js' + V);

const KV_NAME = 'pshik-node-v2';
const CHAIN_ID = 734903;
let kvdb = null;
let provider = null;
let net = null;
let chainMeta = null;
let queue = Promise.resolve();
let timer = null;

// ---------------------------------------------------------------- хранилище ключ-значение

function promised(r) {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function openKV() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(KV_NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error('База узла занята другой вкладкой'));
  });
}

function write(fn) {
  return new Promise((resolve, reject) => {
    const t = kvdb.transaction('kv', 'readwrite');
    fn(t.objectStore('kv'));
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Запись прервана'));
  });
}

const store = {
  get: (k) => promised(kvdb.transaction('kv').objectStore('kv').get(k)),
  set: (k, v) => write((s) => s.put(v, k)),
  del: (k) => write((s) => s.delete(k)),
  keys: async (prefix) => (await promised(kvdb.transaction('kv').objectStore('kv').getAllKeys(IDBKeyRange.bound(prefix, prefix + '￿')))).map(String),
  clear: () => write((s) => s.clear()),
};

function deleteDatabase(name) {
  return new Promise((resolve) => {
    const r = indexedDB.deleteDatabase(name);
    r.onsuccess = r.onerror = r.onblocked = () => resolve();
  });
}

// ---------------------------------------------------------------- запуск узла

function post(msg) {
  self.postMessage(msg);
}

async function init() {
  if (net) return net.status();
  post({ type: 'progress', text: 'Загружаем контракт…' });
  const artifact = await (await fetch('../contract.json' + V, { cache: 'no-cache' })).json();
  const codeHash = ethers.keccak256(artifact.bytecode);
  kvdb = kvdb || (await openKV());
  chainMeta = await store.get('chain');
  if (chainMeta && chainMeta.codeHash !== codeHash) {
    // Новая версия контракта: старую учебную сеть удаляем целиком.
    post({ type: 'progress', text: 'Вышла новая версия контракта — пересоздаём сеть…', upgrade: true });
    await deleteDatabase(chainMeta.dbName);
    await store.clear();
    chainMeta = null;
  }
  if (!chainMeta) {
    chainMeta = {
      mnemonic: ethers.Wallet.createRandom().mnemonic.phrase,
      genesis: Date.now(),
      codeHash,
      dbName: 'pshik-chain-v2-' + codeHash.slice(2, 10),
      created: new Date().toISOString(),
    };
    await deleteDatabase(chainMeta.dbName);
    await store.set('chain', chainMeta);
  }
  post({ type: 'progress', text: 'Запускаем узел EVM…' });
  provider = Ganache.provider({
    logging: { quiet: true },
    database: { dbPath: chainMeta.dbName },
    wallet: { mnemonic: chainMeta.mnemonic, totalAccounts: 8 },
    chain: { chainId: CHAIN_ID, networkId: CHAIN_ID, hardfork: 'berlin', time: new Date(chainMeta.genesis) },
    miner: { defaultGasPrice: 0, timestampIncrement: 1 },
  });
  await provider.request({ method: 'eth_blockNumber', params: [] });
  net = PSHNetwork.create({
    ethers, artifact, seed: PSH.seed, attendance: PSH.attendance, mnemonic: chainMeta.mnemonic, store,
    request: (method, params) => provider.request({ method, params }),
    progress: (p) => post(Object.assign({ type: 'progress' }, p)),
    origin: self.location.origin,
  });
  await net.loadMeta();
  await net.ensureSetup();
  return net.status();
}

async function reset() {
  if (timer) clearInterval(timer);
  timer = null;
  try { if (provider) await provider.disconnect(); } catch (e) { /* узел уже остановлен */ }
  provider = null;
  net = null;
  kvdb = kvdb || (await openKV());
  const meta = await store.get('chain');
  if (meta) await deleteDatabase(meta.dbName);
  await store.clear();
  kvdb.close();
  kvdb = null;
  await deleteDatabase(KV_NAME);
  return { ok: true };
}

// ---------------------------------------------------------------- методы узла

const METHODS = {
  init: () => init(),
  reset: () => reset(),
  status: () => net.status(),
  snapshot: (address) => net.snapshot(address || null),
  challenge: (address) => net.challenge(address),
  join: (p) => net.join(p),
  nonce: (address) => net.nonce(address),
  submit: (raw) => net.broadcast(raw),
  reportMessage: (address, program, intervals) => net.reportMessage(ethers.getAddress(address), Number(program), intervals),
  report: (p) => net.report(p),
  appeal: (p) => net.appeal(p),
  appeals: (address) => net.appeals(address),
  operatorView: () => net.operatorView(),
  operator: (action, p) => net.operator(action, p),
  explorer: (q) => net.explorer(q),

};

const MUTATING = new Set(['join', 'submit', 'report', 'operator', 'appeal']);

function enqueue(method, params) {
  const job = queue.then(async () => {
    const fn = METHODS[method];
    if (!fn) throw new Error('Неизвестный метод узла: ' + method);
    if (method !== 'init' && method !== 'reset' && !net) throw new Error('Узел ещё не запущен');
    return fn.apply(null, params || []);
  });
  queue = job.catch(() => {});
  return job;
}

self.onmessage = (e) => {
  const { id, method, params } = e.data || {};
  enqueue(method, params).then(
    (result) => {
      post({ id, result });
      if (MUTATING.has(method)) post({ type: 'changed', reason: method });
    },
    (err) => post({ id, error: { message: (err && err.message) || String(err), code: (err && err.code) || null } }),
  );
};
