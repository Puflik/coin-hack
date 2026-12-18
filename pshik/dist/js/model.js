/* Модель представления данных кошелька и операций. */
window.PSH = window.PSH || {};

PSH.model = (function () {
  const { fmt, esc } = PSH.ui;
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

  function programs() {
    return (snap()?.programs || []).filter(p => p.managed).map(p => ({
      ...p, short: p.title, dateLabel: datesLabel(p.sessions), last: p.sessions.at(-1)?.end || 0,
    }));
  }

  function orderTitle(order) {
    return order.product?.title || `Товар №${order.item}`;
  }

  function program(id) {
    const chain = snap()?.programs[id];
    const title = chain?.title || `Программа №${id}`;
    return { ...chain, title, short: title };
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
      if (r && (r.status === 'rejected' || r.status === 'review')) list.push({ id: 'report:' + p.id + ':' + r.status, icon: 'alert', title: r.status === 'review' ? `Табель на сверке · ${p.short}` : `Табель не принят · ${p.short}`, text: r.reason || '', time: r.submittedAt, href: `#/managed-events/${p.key}` });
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
    try { return JSON.parse(localStorage.getItem('pshik-bookmarks') || '[]'); } catch (e) { return []; }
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
    ORDER_STAGE,
    orderTitle, program, describe, holds, pendingReports, myEnrollments,
    notifications, unreadCount, markRead, readSet, bookmarks, toggleBookmark, name, firstName, joined, peerName, esc,
  };
})();
