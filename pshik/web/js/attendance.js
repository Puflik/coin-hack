/* ==========================================================================
   «Пшик» · расчёт табеля.
   Интервалы — секунды UTC, конец не включается. Время пересекается с
   расписанием сессий, пересечения объединяются, перерывы и время вне
   расписания не оплачиваются, лимит 6 часов в локальные сутки Екатеринбурга.
   Округление — один раз в конце программы: floor(секунды × ставка / 3600).
   Работает в браузере (PSH.attendance) и в Node (module.exports).
   ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else (root.PSH = root.PSH || {}).attendance = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const YEKT = 5 * 3600;
  const DAY = 86400;
  const DAY_CAP = 21600;
  const MIN_SECONDS = 1800;

  /** Начало локальных суток Екатеринбурга (UTC-секунды) для момента t. */
  function dayStart(t) {
    return Math.floor((t + YEKT) / DAY) * DAY - YEKT;
  }

  function clock(hhmm) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm).trim());
    if (!m) throw new Error('Время в формате ЧЧ:ММ');
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h > 24 || min > 59 || (h === 24 && min > 0)) throw new Error('Время в формате ЧЧ:ММ');
    return h * 3600 + min * 60;
  }

  /** Сессии программы в UTC-секундах относительно дня запуска сети. */
  function schedule(program, baseDay) {
    return program.days.map((d, index) => {
      const day = baseDay + d.offset * DAY;
      return { index, day, start: day + clock(d.from), end: day + clock(d.to), title: d.title || '' };
    });
  }

  /**
   * Нормализует отметки посещения.
   * @param visits массив [вход, выход] в UTC-секундах
   * @param sessions результат schedule()
   * @param other интервалы этого участника в других программах — пересечение требует ручной сверки
   */
  function normalize(visits, sessions, other) {
    for (const v of visits) {
      if (!Array.isArray(v) || !Number.isSafeInteger(v[0]) || !Number.isSafeInteger(v[1]) || v[1] <= v[0]) {
        throw new Error('Проверьте время входа и выхода');
      }
    }
    const pieces = [];
    sessions.forEach((s, i) => {
      const cuts = visits
        .map(([a, b]) => [Math.max(a, s.start), Math.min(b, s.end)])
        .filter(([a, b]) => a < b)
        .sort((x, y) => x[0] - y[0]);
      const merged = [];
      for (const [a, b] of cuts) {
        const last = merged[merged.length - 1];
        if (last && a <= last[1]) last[1] = Math.max(last[1], b);
        else merged.push([a, b]);
      }
      merged.forEach(([a, b]) => pieces.push([a, b, i]));
    });
    pieces.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    if (other && other.length) {
      for (const [a, b] of pieces) {
        if (other.some(([x, y]) => x < b && a < y)) throw new Error('Время пересекается с другой программой — нужна ручная сверка');
      }
    }
    const perSession = sessions.map(() => 0);
    const paidIntervals = [];
    const daily = new Map();
    let cover = -Infinity;
    for (const piece of pieces) {
      let a = Math.max(piece[0], cover);
      const b = piece[1];
      if (b <= a) continue;
      cover = b;
      while (a < b) {
        const day = dayStart(a);
        const end = Math.min(b, day + DAY);
        const used = daily.get(day) || 0;
        const eligible = Math.min(end - a, DAY_CAP - used);
        if (eligible > 0) {
          perSession[piece[2]] += eligible;
          daily.set(day, used + eligible);
          paidIntervals.push([a, a + eligible, piece[2]]);
        }
        a = end;
      }
    }
    const total = perSession.reduce((s, x) => s + x, 0);
    return { perSession, total, paidIntervals };
  }

  function payout(total, rate) {
    return total < MIN_SECONDS ? 0 : Math.floor((total * rate) / 3600);
  }

  /** Личный максимум роли за программу. */
  function roleMax(program, role) {
    const cap = Math.min(...program.days.map((d) => clock(d.to) - clock(d.from)), DAY_CAP);
    return Math.floor((program.rate[role] * program.days.length * cap) / 3600);
  }

  function dayCap(program) {
    return Math.min(...program.days.map((d) => clock(d.to) - clock(d.from)), DAY_CAP);
  }

  /** Бюджет программы: места × личный максимум по каждой роли. */
  function budget(program) {
    let sum = 0;
    for (let r = 1; r < 4; r++) sum += program.seats[r] * roleMax(program, r);
    return sum;
  }

  function minutesLabel(seconds) {
    const m = Math.floor(seconds / 60);
    const h = Math.floor(m / 60);
    const rest = m % 60;
    if (!h) return `${rest} мин`;
    return rest ? `${h} ч ${rest} мин` : `${h} ч`;
  }

  return { YEKT, DAY, DAY_CAP, MIN_SECONDS, dayStart, clock, schedule, normalize, payout, roleMax, dayCap, budget, minutesLabel };
});
