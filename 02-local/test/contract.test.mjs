// Приёмочные примеры из PSH_TECHNICAL_SPEC.md и PSH_ECONOMY.md на настоящем EVM (Ganache, berlin).
import test from 'node:test';
import assert from 'node:assert/strict';
import {ethers} from 'ethers';
import {startChain, deploy, rejects} from './helpers.mjs';

const Kind = {Mint: 0, Grant: 1, Admit: 2, Suspend: 3, Restore: 4};
const op = () => ethers.hexlify(ethers.randomBytes(32));
const N = Number;

async function setup() {
  const g = startChain();
  const c = await deploy(g);
  const [c0, c1, c2, c3, org, partner, alice, bob, carol, dave, eve, outsider] = c.w;
  async function decide(kind, who, person, amount) {
    const id = N((await c.call('counts'))[3]);
    const deadline = (await c.now()) + 86400;
    await c.send(c0, 'propose', [kind, who, person, amount, deadline]);
    await c.send(c1, 'approve', [id]);
    await c.send(c2, 'approve', [id]);
    return id;
  }
  async function audit() {
    assert.equal(await c.call('audit'), true, 'supply == treasury + fund + reserved + circulating');
  }
  const bal = async (w) => N(await c.call('balance', [w.address]));
  return {g, c, c0, c1, c2, c3, org, partner, alice, bob, carol, dave, eve, outsider, decide, audit, bal};
}

async function members(s, list, grant) {
  for (const [i, w] of list.entries()) {
    await s.decide(Kind.Admit, w.address, ethers.id('member-' + w.address), 0);
    if (grant[i]) await s.decide(Kind.Grant, w.address, ethers.ZeroHash, grant[i]);
  }
}

test('совет 3 из 4, допуск, переводы, приостановка', async () => {
  const s = await setup();
  const {c, c0, c1, c2, c3, alice, bob, outsider} = s;
  try {
    const deadline = (await c.now()) + 86400;
    await rejects(c.send(alice, 'propose', [Kind.Mint, ethers.ZeroAddress, ethers.ZeroHash, 10000, deadline]), 'auth');
    await c.send(c0, 'propose', [Kind.Mint, ethers.ZeroAddress, ethers.ZeroHash, 10000, deadline]);
    await rejects(c.send(c0, 'approve', [0]), 'voted');
    await c.send(c1, 'approve', [0]);
    assert.equal(N(await c.call('supply')), 0, 'два голоса не исполняют решение');
    await c.send(c2, 'approve', [0]);
    assert.equal(N(await c.call('supply')), 10000);
    assert.equal(N(await c.call('treasury')), 10000);
    await rejects(c.send(c3, 'approve', [0]), 'closed');

    await members(s, [alice, bob], [164, 300]);
    assert.equal(await c.call('active', [alice.address]), true);
    assert.equal(await c.call('memberId', [alice.address]), ethers.id('member-' + alice.address));
    await rejects(c.send(c0, 'propose', [Kind.Admit, outsider.address, ethers.id('member-' + alice.address), 0, deadline]), 'args');

    const o = op();
    await c.send(alice, 'transfer', [bob.address, 5, o]);
    assert.equal(await s.bal(alice), 159);
    assert.equal(await s.bal(bob), 305);
    await rejects(c.send(alice, 'transfer', [bob.address, 5, o]), 'repeat');
    await rejects(c.send(alice, 'transfer', [outsider.address, 5, op()]), 'inactive');
    await rejects(c.send(alice, 'transfer', [bob.address, 0, op()]), 'args');
    await rejects(c.send(alice, 'transfer', [bob.address, 1000, op()]), 'funds');

    await s.decide(Kind.Suspend, bob.address, ethers.ZeroHash, 0);
    await rejects(c.send(alice, 'transfer', [bob.address, 1, op()]), 'inactive');
    await rejects(c.send(bob, 'transfer', [alice.address, 1, op()]), 'inactive');
    assert.equal(await s.bal(bob), 305, 'приостановка сохраняет баланс');
    await s.decide(Kind.Restore, bob.address, ethers.ZeroHash, 0);
    await c.send(bob, 'transfer', [alice.address, 5, op()]);
    assert.equal(await s.bal(alice), 164);
    assert.equal(N(await c.call('circulating')), 464);
    await s.audit();
  } finally {
    await s.g.disconnect();
  }
});

test('программа: бюджет 1200, 210 минут = 21 PSH, порог 30 минут, однократная выплата', async () => {
  const s = await setup();
  const {c, org, alice, bob, carol, dave} = s;
  try {
    await s.decide(Kind.Mint, ethers.ZeroAddress, ethers.ZeroHash, 10000);
    await members(s, [alice, bob, carol, dave], [164, 0, 0, 0]);
    await rejects(c.send(alice, 'publish', [[0, 6, 10, 14], [0, 30, 2, 0], 2, 10800]), 'auth');
    await c.send(org, 'publish', [[0, 6, 10, 14], [0, 30, 2, 0], 2, 10800]);
    const p = await c.call('program', [0]);
    assert.equal(N(p.budget), 1200, '30 × 36 + 2 × 60');
    assert.equal(N(await c.call('fund')), 1200);

    await c.send(alice, 'enroll', [0, 1]);
    await rejects(c.send(alice, 'enroll', [0, 2]), 'enrolled');
    await rejects(c.send(carol, 'enroll', [0, 3]), 'seats');
    const ma = await c.call('memberId', [alice.address]);
    await c.send(org, 'settle', [0, ma, [5400, 7200], ethers.id('табель')]);
    assert.equal(await s.bal(alice), 164 + 21);
    assert.equal(N(await c.call('earned', [ma])), 21);
    await rejects(c.send(org, 'settle', [0, ma, [5400, 7200], ethers.id('табель')]), 'state');

    await c.send(carol, 'enroll', [0, 1]);
    const mc = await c.call('memberId', [carol.address]);
    await rejects(c.send(org, 'settle', [0, mc, [1799, 0], ethers.id('x')]), 'minimum');
    await rejects(c.send(org, 'settle', [0, mc, [10801, 0], ethers.id('x')]), 'cap');
    await rejects(c.send(org, 'settle', [0, mc, [1800], ethers.id('x')]), 'days');
    await c.send(org, 'settle', [0, mc, [1800, 0], ethers.id('x')]);
    assert.equal(await s.bal(carol), 3, 'ровно 30 минут при 6 PSH/ч');

    await c.send(bob, 'enroll', [0, 2]);
    const mb = await c.call('memberId', [bob.address]);
    await c.send(org, 'settle', [0, mb, [10800, 10800], ethers.id('y')]);
    assert.equal(await s.bal(bob), 60, 'волонтёр: 2 дня по 3 часа × 10 PSH');

    await c.send(dave, 'enroll', [0, 1]);
    await c.send(dave, 'withdraw', [0]);
    const md = await c.call('memberId', [dave.address]);
    await rejects(c.send(org, 'settle', [0, md, [3600, 0], ethers.id('z')]), 'state');
    assert.equal(N((await c.call('program', [0])).seats[1]), 28);

    const before = N(await c.call('treasury'));
    await c.send(org, 'closeProgram', [0]);
    assert.equal(N(await c.call('treasury')), before + 1200 - 21 - 3 - 60);
    assert.equal(N(await c.call('fund')), 0);
    await rejects(c.send(dave, 'enroll', [0, 1]), 'closed');
    await s.audit();
  } finally {
    await s.g.disconnect();
  }
});

test('каталог: смешанная оплата 30 PSH + 220 ₽, возвраты, идемпотентность', async () => {
  const s = await setup();
  const {c, partner, alice} = s;
  try {
    await s.decide(Kind.Mint, ethers.ZeroAddress, ethers.ZeroHash, 10000);
    await members(s, [alice], [164]);
    await rejects(c.send(partner, 'list', [10, 5, 25000, 0]), 'args');
    await rejects(c.send(alice, 'list', [10, 5, 0, 0]), 'auth');
    await c.send(partner, 'list', [10, 2, 0, 0]);
    await c.send(partner, 'list', [0, 20, 25000, 0]);
    await c.send(partner, 'list', [25, 0, 0, 1]);

    const o1 = op();
    await c.send(alice, 'order', [0, 0, o1]);
    assert.equal(await s.bal(alice), 154);
    assert.equal(N(await c.call('holdOf', [alice.address])), 10);
    await rejects(c.send(alice, 'order', [0, 0, o1]), 'repeat');
    await rejects(c.send(alice, 'order', [1, 51, op()]), 'discount');
    await c.send(alice, 'order', [1, 30, op()]);
    const lunch = await c.call('orders', [1]);
    assert.equal(N(lunch.rubKop), 22000, 'чек 250 ₽ − 30 ₽ скидки = 220 ₽');
    assert.equal(N(await c.call('discountBudget')), 1470);
    await rejects(c.send(alice, 'order', [2, 0, op()]), 'stock');

    await c.send(partner, 'resolve', [0, true]);
    assert.equal(await s.bal(partner), 10);
    await rejects(c.send(partner, 'resolve', [0, true]), 'stage');
    await rejects(c.send(alice, 'resolve', [1, false]), 'auth');
    await c.send(partner, 'resolve', [1, false]);
    assert.equal(await s.bal(alice), 154);
    assert.equal(N((await c.call('items', [1])).stock), 20);
    assert.equal(N(await c.call('discountBudget')), 1500);

    await c.send(alice, 'order', [0, 0, op()]);
    const t = await c.now();
    await c.send(alice, 'resolve', [2, false], {at: t + 7 * 86400 + 5});
    assert.equal(await s.bal(alice), 154, 'покупатель вернул PSH после срока выдачи');
    assert.equal(N(await c.call('reserved')), 0);
    await s.audit();
  } finally {
    await s.g.disconnect();
  }
});

