/* ==========================================================================
   «Пшик» · модель экрана: соединяет снимок сети с описаниями из seed.js.
   Здесь только чтение и подписи для интерфейса, денежной логики нет —
   все суммы приходят из контракта.
   ========================================================================== */
window.PSH = window.PSH || {};

PSH.model = (function () {
  const { fmt, esc } = PSH.ui;
  const seed = PSH.seed;
  const A = PSH.attendance;
  const snap = () => PSH.store.snap;
  const ORDER_STAGE = ['', 'К выдаче', 'Выдан', 'Возвращён'];

  function datesLabel(sessions) {
    if (!sessions || !sessions.length) return '';
    const first = sessions[0].start;
    const last = sessions[sessions.length - 1].start;
    const wd = (t) => fmt.weekday(t).replace('.', '');
    if (sessions.length === 1) return `${fmt.dayMonth(first)} · ${wd(first)}`;
    const sameMonth = fmt.monthShort(first) === fmt.monthShort(last);
    const span = sameMonth ? `${fmt.dayNum(first)}–${fmt.dayMonth(last)}` : `${fmt.dayMonth(first)} – ${fmt.dayMonth(last)}`;
    return `${span} · ${wd(first)}–${wd(last)}`;
  }

  function roleList(p) {
    const out = [];
    for (let r = 1; r < 4; r++) {
      if (p.rate[r] > 0 && (p.seats[r] > 0 || (p.chain && p.chain.seats[r] > 0) || seed.programs[p.id].seats[r] > 0)) {
        out.push({ role: r, name: seed.roles[r].name, duties: seed.roles[r].duties, rate: p.rate[r], max: A.roleMax(seed.programs[p.id], r), free: p.chain ? p.chain.seats[r] : seed.programs[p.id].seats[r], total: seed.programs[p.id].seats[r] });
      }
    }
    return out;
  }

  function programs() {
    const s = snap();
    return seed.programs.map((meta, id) => {
      const chain = s && s.programs[id];
      const sessions = chain ? chain.sessions : [];
      const p = Object.assign({}, meta, { id, chain, sessions, kind: 'program', rewarded: true });
      p.roles = roleList(p);
      const rates = p.roles.map((r) => r.rate);
      const maxes = p.roles.map((r) => r.max);
      p.rewardLabel = rates.length ? `до ${Math.max(...maxes)} PSH · ${Math.min(...rates) === Math.max(...rates) ? rates[0] : Math.min(...rates) + '–' + Math.max(...rates)} PSH/ч` : '';
      p.dateLabel = datesLabel(sessions);
      p.first = sessions.length ? sessions[0].start : 0;
      p.last = sessions.length ? sessions[sessions.length - 1].end : 0;
      const free = p.roles.reduce((sum, r) => sum + (r.free || 0), 0);
      p.seatsLabel = chain && !chain.open ? 'Запись закрыта' : free ? `Свободно ${free} ${fmt.plural(free, 'место', 'места', 'мест')}` : 'Мест нет';
      p.my = chain && chain.my;
      return p;
    });
  }

  function announcements() {
    const s = snap();
    const base = s ? s.startDay : A.dayStart(Math.floor(Date.now() / 1000));
    return seed.announcements.map((a) => {
      const start = base + a.day.offset * A.DAY + A.clock(a.day.from);
      return Object.assign({}, a, { kind: 'announcement', external: true, rewarded: false, first: start, last: start, dateLabel: `${fmt.dayMonth(start)} · ${fmt.weekday(start).replace('.', '')} · ${a.day.from}`, seatsLabel: 'Вход свободный' });
    });
  }

  function events() {
    return programs().filter(p => !p.hidden).concat(announcements()).sort((a, b) => a.first - b.first);
  }

  function eventByKey(key) {
    return events().find((e) => e.key === key);
  }

  function items() {
    const s = snap();
    return seed.items.map((meta, id) => {
      const chain = s && s.items[id];
      const it = Object.assign({}, meta, { id, chain });
      it.stock = chain ? chain.stock : meta.stock;
      it.inStock = it.unlimited || it.stock > 0;
      it.mixed = meta.check > 0;
      it.maxDiscount = it.mixed ? Math.floor((meta.check * 20) / 10000) : 0;
      it.stockLabel = it.unlimited ? 'Без ограничения' : !it.inStock ? 'Закончился' : it.stock <= 5 ? `Осталось ${it.stock}` : `В наличии ${it.stock} шт.`;
      it.sectorLabel = seed.sectors[meta.sector];
      return it;
    });
  }

  function itemByKey(key) {
    return items().find((i) => !i.hidden && i.key === key);
  }

  function orderTitle(o) {
    return seed.items[o.item] ? seed.items[o.item].title : `Товар №${o.item}`;
  }

  function program(id) {
    const chain = snap()?.programs[id];
    const title = chain?.title || `Программа №${id}`;
    return seed.programs[id] || { ...chain, title, short: title };
  }

  /** Описание строки истории по событию Flow. */
  function describe(e) {
    const s = snap();
    const out = { dir: e.delta >= 0 ? 'in' : 'out', sum: Math.abs(e.delta), status: null, href: `#/activity/${encodeURIComponent(e.id)}` };
    switch (e.kind) {
      case 'grant':
        Object.assign(out, { icon: 'gift', type: 'grant', title: 'Начисление из казны', meta: 'Решение совета 3 из 4' });
        break;
      case 'transfer':
        Object.assign(out, e.delta < 0
          ? { icon: 'send', type: 'transfer', title: `Перевод · ${e.counterpartyName}`, meta: 'Перевод внутри закрытой сети' }
          : { icon: 'receive', type: 'transfer', title: `Перевод от ${e.counterpartyName}`, meta: 'Перевод внутри закрытой сети' });
        break;
      case 'order-payment':
        Object.assign(out, { icon: 'box', type: 'purchase', title: 'Оплата заказа', meta: 'Оплата листиками', shopOrder: e.orderId });
        break;
      case 'reward': {
        const reward = s && s.rewards.find((r) => r.tx === e.tx);
        const p = s && s.programs[e.ref];
        const rate = p && p.my && p.my.role ? p.rate[p.my.role] : 0;
        Object.assign(out, { icon: 'sparkles', type: 'reward', title: program(e.ref).short, meta: reward ? `Подтверждено ${fmt.duration(reward.seconds)} · ${rate} PSH/ч` : 'Начисление за участие' });
        break;
      }
      case 'order': {
        const o = s && s.orders.find((x) => x.id === e.ref);
        Object.assign(out, { icon: 'box', type: 'purchase', title: o ? orderTitle(o) : 'Заказ', meta: `Заказ №${e.ref + 1} · резерв до выдачи`, order: e.ref });
        if (o && o.stage === 1) out.status = 'wait';
        break;
      }
      case 'order-refund': {
        const o = s && s.orders.find((x) => x.id === e.ref);
        Object.assign(out, { icon: 'refresh', type: 'refund', title: `Возврат · ${o ? orderTitle(o) : 'заказ'}`, meta: `Заказ №${e.ref + 1}`, order: e.ref });
        break;
      }
      default:
        Object.assign(out, { icon: 'info', type: 'other', title: 'Движение средств', meta: e.kind });
    }
    out.dateLabel = fmt.dateTime(e.time);
    out.day = fmt.day(e.time);
    return out;
  }

  /** Из чего сейчас состоит резерв пользователя. */
  function holds() {
    const s = snap();
    if (!s || !s.me) return [];
    const out = [];
    s.orders.filter((o) => o.stage === 1).forEach((o) => out.push({ label: `Заказ №${o.id + 1} · ${orderTitle(o)}`, sum: o.amount, href: `#/orders/${o.id}` }));
    return out;
  }

  function pendingReports() {
    return programs().filter((p) => p.my && p.my.report && p.my.report.status === 'pending' && !p.my.paid);
  }

  function myEnrollments() {
    return programs().filter((p) => p.my && p.my.role);
  }

  function notifications() {
    const s = snap();
    if (!s || !s.me) return [];
    const list = [];
    s.history.forEach((e) => {
      if (e.delta <= 0 || e.kind === 'sale') return;
      const d = describe(e);
      list.push({ id: 'flow:' + e.id, icon: d.icon, title: `${d.title} · +${d.sum} PSH`, text: d.meta, time: e.time, href: d.href });
    });
    s.orders.forEach((o) => {
      if (o.stage === 2 && o.resolvedAt) list.push({ id: 'order:' + o.id + ':2', icon: 'box', title: `Заказ №${o.id + 1} выдан`, text: orderTitle(o), time: o.resolvedAt, href: `#/orders/${o.id}` });
    });
    programs().forEach((p) => {
      const r = p.my && p.my.report;
      if (r && (r.status === 'rejected' || r.status === 'review')) list.push({ id: 'report:' + p.id + ':' + r.status, icon: 'alert', title: r.status === 'review' ? `Табель на сверке · ${p.short}` : `Табель не принят · ${p.short}`, text: r.reason || '', time: r.submittedAt, href: `#/events/${p.key}` });
    });
    return list.sort((a, b) => b.time - a.time);
  }

  function readSet() {
    try { return new Set(JSON.parse(localStorage.getItem('pshik-read') || '[]')); } catch (e) { return new Set(); }
  }

  function unreadCount() {
    const read = readSet();
    return notifications().filter((n) => !read.has(n.id)).length;
  }

  function markRead(ids) {
    const read = readSet();
    ids.forEach((id) => read.add(id));
    try { localStorage.setItem('pshik-read', JSON.stringify([...read].slice(-400))); } catch (e) { /* без сохранения */ }
  }

  function bookmarks() {
    try { return JSON.parse(localStorage.getItem('pshik-bookmarks') || '["school"]'); } catch (e) { return []; }
  }

  function toggleBookmark(key) {
    const list = bookmarks();
    const i = list.indexOf(key);
    if (i >= 0) list.splice(i, 1);
    else list.push(key);
    try { localStorage.setItem('pshik-bookmarks', JSON.stringify(list)); } catch (e) { /* без сохранения */ }
    return i < 0;
  }

  function name() {
    const s = snap();
    const p = (s && s.me && s.me.profile) || PSH.wallet.profile();
    return p && p.name ? p.name : 'Гость';
  }

  function firstName() {
    const n = name().trim().split(/\s+/);
    return n.length > 1 ? n[n.length > 2 ? 1 : 0] : n[0];
  }

  function joined() {
    const s = snap();
    return !!(PSH.wallet.has() && s && s.me && s.me.joined && s.me.address.toLowerCase() === String(PSH.wallet.address()).toLowerCase());
  }

  function peerName(address) {
    const s = snap();
    const p = s && s.peers.find((x) => x.address.toLowerCase() === String(address).toLowerCase());
    return p ? p.name : fmt.short(address);
  }

  return {
    ORDER_STAGE, datesLabel, programs, announcements, events, eventByKey, items, itemByKey,
    orderTitle, program, describe, holds, pendingReports, myEnrollments,
    notifications, unreadCount, markRead, readSet, bookmarks, toggleBookmark, name, firstName, joined, peerName, esc,
  };
})();
