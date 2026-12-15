// Сквозной сценарий узла: тот же network.js, что работает в Web Worker сайта,
// поверх Ganache в Node. Проверяет развёртывание, допуск подписью, переводы,
// заказы, торги, табель и выплату, обозреватель и перезапуск с диска.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createRequire} from 'node:module';
import ganache from 'ganache';
import {ethers} from 'ethers';
import {compile} from '../scripts/compile.mjs';

const require = createRequire(import.meta.url);
const seed = require('../scripts/demo-seed.cjs');
const attendance = require('../web/js/attendance.js');
const PSHNetwork = require('../web/js/network.js');

function memoryStore() {
  const map = new Map();
  return {
    async get(k) { return map.has(k) ? structuredClone(map.get(k)) : undefined; },
    async set(k, v) { map.set(k, structuredClone(v)); },
    async keys(prefix) { return [...map.keys()].filter((k) => k.startsWith(prefix)).sort(); },
    async del(k) { map.delete(k); },
  };
}

function chain(dbPath, mnemonic, ms) {
  return ganache.provider({
    logging: {quiet: true},
    database: {dbPath},
    wallet: {mnemonic, totalAccounts: 8},
    chain: {chainId: 734903, hardfork: 'berlin', time: new Date(ms)},
    miner: {defaultGasPrice: 0, timestampIncrement: 1},
  });
}

test('узел учебной сети: полный сценарий студента и перезапуск', async () => {
  const artifact = await compile();
  const iface = new ethers.Interface(artifact.abi);
  const dbPath = fs.mkdtempSync(path.join(os.tmpdir(), 'pshik-chain-'));
  const mnemonic = ethers.Wallet.createRandom().mnemonic.phrase;
  let clock = Date.UTC(2026, 11, 2, 5, 0, 0);
  const store = memoryStore();
  const events = [];
  let g = chain(dbPath, mnemonic, clock);
  const make = (provider) => PSHNetwork.create({
    ethers, artifact, seed, attendance, mnemonic, store,
    request: (method, params) => provider.request({method, params}),
    now: () => clock, progress: (p) => events.push(p), origin: 'https://example.github.io',
  });
  let net = make(g);
  try {
    // ---- развёртывание
    await net.ensureSetup();
    assert.ok(events.some((e) => /готова/.test(e.text)));
    let pub = await net.snapshot(null);
    assert.equal(pub.programs.length, seed.programs.length);
    assert.equal(pub.items.length, seed.items.length);
    assert.equal(pub.stats.audit, true);
    assert.equal(pub.stats.supply, seed.mint);
    assert.equal(pub.programs[0].budget, 1200);
    assert.equal(pub.items[6].stock, 0);

    // ---- допуск подписью одноразового запроса
    const user = ethers.Wallet.createRandom();
    const {message} = await net.challenge(user.address);
    await assert.rejects(net.join({address: user.address, signature: await ethers.Wallet.createRandom().signMessage(message), name: 'X'}), /Запрос подписи устарел|Подпись/);
    const again = await net.challenge(user.address);
    await net.join({address: user.address, signature: await user.signMessage(again.message), name: 'Алина Ковалёва', group: 'ИСТб-2401'});
    let me = await net.snapshot(user.address);
    assert.equal(me.me.active, true);
    assert.equal(me.me.balance, seed.welcome);
    assert.equal(me.history[0].kind, 'grant');
    assert.equal(me.me.profile.name, 'Алина Ковалёва');

    const send = async (fn, args) => {
      const nonce = await net.nonce(user.address);
      const raw = await user.signTransaction({to: net.address, data: iface.encodeFunctionData(fn, args), nonce, gasLimit: 3_000_000, gasPrice: 0, chainId: 734903, type: 0});
      return {raw, receipt: await net.broadcast(raw)};
    };
    const op = () => ethers.hexlify(ethers.randomBytes(32));

    // ---- перевод и повтор той же подписанной операции
    const peer = me.peers[0];
    const t = await send('transfer', [peer.address, 6, op()]);
    const repeat = await net.broadcast(t.raw);
    assert.equal(repeat.repeated, true, 'повтор возвращает прежнюю квитанцию');
    me = await net.snapshot(user.address);
    assert.equal(me.me.balance, 158);
    assert.equal(me.history[0].counterpartyName, 'Кристина Шевченко');
    assert.equal(me.history[0].delta, -6);
    await assert.rejects(send('transfer', [peer.address, 10000, op()]), /Недостаточно/);

    // ---- заказы: кофе за 10 PSH, обед 30 PSH + 220 ₽
    await send('order', [1, 0, op()]);
    me = await net.snapshot(user.address);
    assert.equal(me.me.balance, 148);
    assert.equal(me.me.held, 10);
    assert.match(me.orders[0].code, /^PSH-1-[0-9A-F]{4}$/);
    await net.operator('issue', {id: me.orders[0].id});
    await send('order', [0, 30, op()]);
    me = await net.snapshot(user.address);
    assert.equal(me.orders[0].rubKop, 22000);
    assert.equal(me.me.held, 30);
    await net.operator('refund', {id: me.orders[0].id});
    me = await net.snapshot(user.address);
    assert.equal(me.me.balance, 148);
    assert.deepEqual(me.orders.map((o) => o.stage), [3, 2]);

    const nki = seed.items.findIndex(p => p.key === 'nki');
    assert.equal(me.items[nki].price,300);
    await net.operator('restock',{id:nki,stock:0});
    await assert.rejects(send('order',[nki,0,op()]));
    await net.operator('grant',{address:user.address,amount:300});
    await send('order',[nki,0,op()]);
    me=await net.snapshot(user.address);
    assert.equal(me.orders[0].amount,300);
    assert.equal(me.me.held,300);
    await net.operator('issue',{id:me.orders[0].id});
    // ---- программа: запись, табель 90 + 120 минут, подтверждение организатором → 21 PSH
    await send('enroll', [0, 1]);
    me = await net.snapshot(user.address);
    assert.equal(me.programs[0].my.role, 1);
    const s = me.programs[0].sessions;
    const intervals = [[s[0].start, s[0].start + 90 * 60], [s[1].start, s[1].start + 120 * 60]];
    const msg = net.reportMessage(user.address, 0, intervals);
    await assert.rejects(net.report({address: user.address, program: 0, intervals, message: msg + ' ', signature: await user.signMessage(msg)}), /не совпадает/);
    const rep = await net.report({address: user.address, program: 0, intervals, message: msg, signature: await user.signMessage(msg)});
    assert.equal(rep.expected, 21);
    const settled = await net.operator('settle', {key: rep.key});
    assert.equal(settled.status, 'paid');
    me = await net.snapshot(user.address);
    assert.equal(me.me.balance, 169);
    assert.equal(me.me.earned, 21);
    assert.equal(me.rewards[0].amount, 21);
    assert.equal(me.programs[0].my.paid, true);

    // ---- меньше 30 минут — выплаты нет
    await send('enroll', [4, 1]);
    me = await net.snapshot(user.address);
    const q = me.programs[4].sessions;
    const short = [[q[0].start, q[0].start + 29 * 60]];
    const m2 = net.reportMessage(user.address, 4, short);
    const r2 = await net.report({address: user.address, program: 4, intervals: short, message: m2, signature: await user.signMessage(m2)});
    assert.equal((await net.operator('settle', {key: r2.key})).status, 'rejected');

    // ---- обозреватель и кабинет
    const ex = await net.explorer({limit: 5});
    assert.equal(ex.blocks.length, 5);
    assert.ok(ex.blocks.some((b) => b.txs.some((tx) => tx.method === 'settle')));
    const ov = await net.operatorView();
    assert.ok(ov.reports.length >= 2);
    assert.ok(ov.proposals.length >= 7);
    me = await net.snapshot(user.address);
    assert.equal(me.stats.audit, true);

    // ---- перезапуск: тот же каталог данных Ganache и то же хранилище профилей
    const before = me;
    await g.disconnect();
    g = chain(dbPath, mnemonic, clock);
    net = make(g);
    await net.loadMeta();
    await net.ensureSetup();
    const after = await net.snapshot(user.address);
    assert.equal(after.block, before.block, 'после перезапуска новых блоков нет');
    assert.deepEqual(after.me, before.me);
    assert.deepEqual(after.orders, before.orders);
    assert.deepEqual(after.history, before.history);

  } finally {
    await g.disconnect();
    fs.rmSync(dbPath, {recursive: true, force: true});
  }
});
