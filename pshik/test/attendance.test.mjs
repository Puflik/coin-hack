// Расчёт табеля: примеры из PSH_SITE_CONCEPT.md и PSH_TECHNICAL_SPEC.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);
const A = require('../scripts/attendance.cjs');
const seed = require('../scripts/demo-seed.cjs');

const base = A.dayStart(Date.UTC(2026, 11, 2, 5) / 1000); // 2 декабря 2026, полночь Екатеринбурга
const at = (offset, hhmm) => base + offset * A.DAY + A.clock(hhmm);
const program = (days, rate = [0, 6, 10, 14]) => ({rate, seats: [0, 1, 1, 1], days});
const day = (offset, from, to) => ({offset, from, to});

test('пересекающиеся интервалы объединяются: 09:00–10:00 и 09:30–10:30 → 90 минут, 9 PSH', () => {
  const s = A.schedule(program([day(0, '08:00', '14:00')]), base);
  const r = A.normalize([[at(0, '09:00'), at(0, '10:00')], [at(0, '09:30'), at(0, '10:30')]], s);
  assert.equal(r.total, 5400);
  assert.equal(A.payout(r.total, 6), 9);
});

test('порог 30 минут: 29:59 → 0 PSH, 30:00 → 3 PSH', () => {
  assert.equal(A.payout(1799, 6), 0);
  assert.equal(A.payout(1800, 6), 3);
});

test('школа: 90 + 120 минут при 6 PSH/ч → 21 PSH, единственное округление в конце', () => {
  const school = seed.programs[0];
  const s = A.schedule(school, base);
  const visits = [[s[0].start, s[0].start + 90 * 60], [s[1].start, s[1].start + 120 * 60]];
  const r = A.normalize(visits, s);
  assert.deepEqual(r.perSession, [5400, 7200]);
  assert.equal(A.payout(r.total, school.rate[1]), 21);
  assert.equal(A.roleMax(school, 1), 36);
  assert.equal(A.budget(school), 1200);
});

test('время вне расписания и перерывы не оплачиваются, лимит 6 часов в сутки', () => {
  const s = A.schedule(program([day(0, '10:00', '13:00'), day(0, '14:00', '18:00')]), base);
  const r = A.normalize([[at(0, '09:00'), at(0, '19:00')]], s);
  assert.equal(r.total, 6 * 3600, '3 ч + 4 ч расписания, но не более 6 ч в сутки');
  assert.deepEqual(r.perSession, [3 * 3600, 3 * 3600]);
});

test('недели: 3+0+3 часа → 36 PSH, семь дней по 4 часа → 168 PSH, неделя 7×3 ч → 126 PSH', () => {
  const three = program([0, 1, 2].map((o) => day(o, '10:00', '13:00')));
  const s3 = A.schedule(three, base);
  const v3 = [[s3[0].start, s3[0].end], [s3[2].start, s3[2].end]];
  assert.equal(A.payout(A.normalize(v3, s3).total, 6), 36);
  const week4 = program([0, 1, 2, 3, 4, 5, 6].map((o) => day(o, '10:00', '14:00')));
  const s4 = A.schedule(week4, base);
  assert.equal(A.payout(A.normalize(s4.map((x) => [x.start, x.end]), s4).total, 6), 168);
  const week3 = program([0, 1, 2, 3, 4, 5, 6].map((o) => day(o, '10:00', '13:00')));
  const s7 = A.schedule(week3, base);
  assert.equal(A.payout(A.normalize(s7.map((x) => [x.start, x.end]), s7).total, 6), 126);
});

test('пересечение с другой программой требует сверки, некорректные отметки отклоняются', () => {
  const s = A.schedule(program([day(0, '10:00', '13:00')]), base);
  assert.throws(() => A.normalize([[at(0, '10:00'), at(0, '11:00')]], s, [[at(0, '10:30'), at(0, '12:00')]]), /сверка/);
  assert.throws(() => A.normalize([[at(0, '11:00'), at(0, '10:00')]], s), /вход/);
});

test('бюджеты всех программ сети совпадают с регламентом', () => {
  const budgets = Object.fromEntries(seed.programs.map((p) => [p.key, A.budget(p)]));
  assert.deepEqual(budgets, {school: 1200, science: 2976, opendoors: 480, volunteer: 240, quest: 600, hackathon: 1488});
});
