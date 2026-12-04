/* ==========================================================================
   «Пшик» · UI-примитивы: иконки, форматирование, статусы, тосты, шторки,
   QR, скелетоны и единый сценарий подписи денежного действия.
   ========================================================================== */
window.PSH = window.PSH || {};

(function () {
  const PATHS = {
    home: '<path d="M3 11l9-8 9 8"/><path d="M5 10v10h5v-6h4v6h5V10"/>',
    wallet: '<rect x="3" y="6" width="18" height="13" rx="3"/><path d="M3 10h18"/><circle cx="16.5" cy="14.5" r="1.3" fill="currentColor" stroke="none"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 9h18M8 3v4M16 3v4"/>',
    store: '<path d="M4 9h16v11H4z"/><path d="M3 9l2-5h14l2 5"/><path d="M9 20v-6h6v6"/>',
    chart: '<path d="M4 4v16h16"/><polyline points="7 15 11 10 14 13 19 6"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 20c1.5-4 4.5-6 8-6s6.5 2 8 6"/>',
    bell: '<path d="M6 9a6 6 0 1 1 12 0c0 5 2 6 2 6H4s2-1 2-6"/><path d="M10 20a2 2 0 0 0 4 0"/>',
    send: '<path d="M21 3L10.5 13.5"/><path d="M21 3l-6.5 18-4-8-8-4z"/>',
    receive: '<path d="M12 3v12"/><path d="M7 11l5 5 5-5"/><path d="M4 20h16"/>',
    qr: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM18 18h3v3h-3z"/>',
    scan: '<path d="M4 8V4h4M20 8V4h-4M4 16v4h4M20 16v4h-4"/><path d="M3 12h18"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    check: '<path d="M4 12l5 5L20 6"/>',
    alert: '<path d="M12 3l10 18H2z"/><path d="M12 9v5M12 17h.01"/>',
    bookmark: '<path d="M6 3h12v18l-6-4-6 4z"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
    arrowRight: '<path d="M4 12h16"/><path d="M14 6l6 6-6 6"/>',
    arrowLeft: '<path d="M20 12H4"/><path d="M10 6l-6 6 6 6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    leaf: '<path d="M5 19C5 9 13 5 20 5c0 8-4 14-13 14z"/><path d="M5 19c2-5 6-8 10-10"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
    external: '<path d="M14 4h6v6"/><path d="M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    refresh: '<path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v5h-5"/>',
    trophy: '<path d="M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M7 5H4v2a3 3 0 0 0 3 3M17 5h3v2a3 3 0 0 1-3 3"/><path d="M12 14v6M8 20h8"/>',
    box: '<path d="M3 8l9-4 9 4-9 4-9-4z"/><path d="M3 8v8l9 4 9-4V8"/><path d="M12 12v8"/>',
    sparkles: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 16l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z"/>',
    x: '<path d="M6 6l12 12M18 6L6 18"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    chevronRight: '<path d="M9 6l6 6-6 6"/>',
    logout: '<path d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4"/><path d="M10 8l-4 4 4 4"/><path d="M6 12h12"/>',
    eye: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="2.5"/>',
    gift: '<rect x="4" y="9" width="16" height="11" rx="1"/><path d="M4 13h16M12 9v11"/><path d="M8 9a2.5 2.5 0 1 1 4-2 2.5 2.5 0 1 1 4 2"/>',
    doc: '<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4"/><path d="M9 12h7M9 16h7"/>',
    shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/><path d="M9 12l2 2 4-4"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c1-3.5 3.5-5.5 6.5-5.5s5.5 2 6.5 5.5"/><circle cx="17" cy="9" r="3"/><path d="M17.5 14c2.3.3 4 2.2 4.5 5"/>',
    cube: '<path d="M12 2l9 5v10l-9 5-9-5V7z"/><path d="M12 12l9-5M12 12v10M12 12L3 7"/>',
    key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M16 7l3 3M14 9l2 2"/>',
    download: '<path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M5 21h14"/>',
    upload: '<path d="M12 21V9"/><path d="M7 14l5-5 5 5"/><path d="M5 3h14"/>',
    hash: '<path d="M5 9h14M5 15h14M10 4L8 20M16 4l-2 16"/>',
    pause: '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>',
    fast: '<path d="M4 6l8 6-8 6zM12 6l8 6-8 6z"/>',
    github: '<path d="M9 19c-4 1.5-4-2-6-2.5M15 21v-3.5c0-1 .1-1.4-.5-2 2.8-.3 5.5-1.4 5.5-6a4.6 4.6 0 0 0-1.3-3.2 4.2 4.2 0 0 0-.1-3.2s-1.1-.3-3.5 1.3a12 12 0 0 0-6.2 0C6.5 2.8 5.4 3.1 5.4 3.1a4.2 4.2 0 0 0-.1 3.2A4.6 4.6 0 0 0 4 9.5c0 4.6 2.7 5.7 5.5 6-.6.6-.6 1.2-.5 2V21"/>',
  };

  function icon(name, cls) {
    return `<svg class="icon ${cls || ''}" viewBox="0 0 24 24" aria-hidden="true">${PATHS[name] || PATHS.info}</svg>`;
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  const nf = new Intl.NumberFormat('ru-RU');
  const num = (n) => nf.format(Number(n) || 0);
  const psh = (n) => `<span class="psh">${num(n)} PSH</span>`;
  const pshPlain = (n) => `${num(n)} PSH`;
  const rubFromKop = (kop) => {
    const r = Number(kop) / 100;
    return (Number.isInteger(r) ? num(r) : r.toLocaleString('ru-RU', { minimumFractionDigits: 2 })) + ' ₽';
  };

  // ---------------------------------------------------------------- даты по Екатеринбургу
  const TZ = 'Asia/Yekaterinburg';
  const F = {
    dayMonth: new Intl.DateTimeFormat('ru-RU', { timeZone: TZ, day: 'numeric', month: 'long' }),
    dayMonthYear: new Intl.DateTimeFormat('ru-RU', { timeZone: TZ, day: 'numeric', month: 'long', year: 'numeric' }),
    time: new Intl.DateTimeFormat('ru-RU', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }),
    weekday: new Intl.DateTimeFormat('ru-RU', { timeZone: TZ, weekday: 'short' }),
    month: new Intl.DateTimeFormat('ru-RU', { timeZone: TZ, month: 'short' }),
    dayNum: new Intl.DateTimeFormat('ru-RU', { timeZone: TZ, day: 'numeric' }),
    ym: new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit' }),
    monthName: new Intl.DateTimeFormat('ru-RU', { timeZone: TZ, month: 'long', year: 'numeric' }),
  };
  const d = (ts) => new Date(Number(ts) * 1000);
  const fmt = {
    dayMonth: (ts) => F.dayMonth.format(d(ts)),
    day: (ts) => F.dayMonthYear.format(d(ts)),
    time: (ts) => F.time.format(d(ts)),
    dateTime: (ts) => `${F.dayMonth.format(d(ts))}, ${F.time.format(d(ts))}`,
    weekday: (ts) => F.weekday.format(d(ts)),
    dayNum: (ts) => F.dayNum.format(d(ts)),
    monthShort: (ts) => F.month.format(d(ts)).replace('.', ''),
    ym: (ts) => F.ym.format(d(ts)).slice(0, 7),
    monthName: (ts) => F.monthName.format(d(ts)).replace(' г.', ''),
    /** «до 3 декабря, 00:00 (Екатеринбург)» */
    deadline: (ts) => `${F.dayMonth.format(d(ts))}, ${F.time.format(d(ts))} (Екатеринбург)`,
    left: (ts, now) => {
      let s = Math.max(0, Number(ts) - Number(now));
      const days = Math.floor(s / 86400);
      s -= days * 86400;
      const h = Math.floor(s / 3600);
      const m = Math.floor((s % 3600) / 60);
      if (days) return `${days} д ${h} ч`;
      if (h) return `${h} ч ${m} мин`;
      return `${Math.max(1, m)} мин`;
    },
    duration: (seconds) => {
      const m = Math.floor(seconds / 60);
      const h = Math.floor(m / 60);
      const r = m % 60;
      if (!h) return `${r} мин`;
      return r ? `${h} ч ${r} мин` : `${h} ч`;
    },
    short: (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '—'),
    hash: (h) => (h ? `${h.slice(0, 10)}…${h.slice(-6)}` : '—'),
    plural: (n, one, few, many) => {
      const a = Math.abs(n) % 100;
      const b = a % 10;
      if (a > 10 && a < 20) return many;
      if (b > 1 && b < 5) return few;
      if (b === 1) return one;
      return many;
    },
  };

  // ---------------------------------------------------------------- статусы
  function badge(kind, label) {
    const map = {
      ok: ['check', 'badge--ok'], wait: ['clock', 'badge--wait'], err: ['alert', 'badge--err'],
      neutral: ['info', 'badge--neutral'], green: ['leaf', 'badge--green'], pink: ['sparkles', 'badge--pink'], outline: ['info', 'badge--outline'],
    };
    const [ic, cls] = map[kind] || map.neutral;
    return `<span class="badge ${cls}">${icon(ic)}${esc(label)}</span>`;
  }

  // ---------------------------------------------------------------- тосты
  function toast(msg, type) {
    let wrap = document.querySelector('.toast-wrap');
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.className = 'toast-wrap';
      wrap.setAttribute('role', 'status');
      wrap.setAttribute('aria-live', 'polite');
      document.body.appendChild(wrap);
    }
    const el = document.createElement('div');
    el.className = `toast ${type ? 'toast--' + type : ''}`;
    el.innerHTML = `${icon(type === 'err' ? 'alert' : type === 'ok' ? 'check' : 'info')}<span>${esc(msg)}</span>`;
    wrap.appendChild(el);
    setTimeout(() => el.remove(), type === 'err' ? 6000 : 3800);
  }

  // ---------------------------------------------------------------- шторки
  let sheetEl = null;
  let sheetLocked = false;
  let lastFocus = null;

  function sheet(html, opts) {
    closeSheet(true);
    lastFocus = document.activeElement;
    sheetLocked = !!(opts && opts.locked);
    sheetEl = document.createElement('div');
    sheetEl.className = 'sheet-overlay';
    sheetEl.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" aria-label="${esc((opts && opts.label) || 'Диалог')}"><div class="sheet__grab"></div><div class="sheet__body">${html}</div></div>`;
    sheetEl.addEventListener('click', (e) => {
      if (e.target === sheetEl && !sheetLocked) closeSheet();
    });
    document.addEventListener('keydown', escClose);
    document.body.appendChild(sheetEl);
    focusFirst();
    return sheetEl.querySelector('.sheet__body');
  }

  function focusFirst() {
    if (!sheetEl) return;
    const f = sheetEl.querySelector('input:not([type=hidden]), select, textarea, button, a[href]');
    if (f) f.focus();
  }

  function setSheet(html, locked) {
    if (!sheetEl) return null;
    sheetLocked = !!locked;
    const body = sheetEl.querySelector('.sheet__body');
    body.innerHTML = html;
    focusFirst();
    return body;
  }

  function escClose(e) {
    if (e.key === 'Escape' && !sheetLocked) closeSheet();
  }

  function closeSheet(silent) {
    if (!sheetEl) return;
    sheetEl.remove();
    sheetEl = null;
    sheetLocked = false;
    document.removeEventListener('keydown', escClose);
    if (!silent && lastFocus && lastFocus.focus) lastFocus.focus();
  }

  // ---------------------------------------------------------------- QR
  function drawQR(canvas, text) {
    if (canvas && PSH.qr) PSH.qr.draw(canvas, text);
  }

  // ---------------------------------------------------------------- скелетоны
  function skeletonList(n) {
    let out = '';
    for (let i = 0; i < (n || 3); i++) out += '<div class="skeleton skeleton--card"></div>';
    return `<div class="list" aria-busy="true" aria-label="Загрузка">${out}</div>`;
  }
  function skeletonCards(n) {
    let out = '';
    for (let i = 0; i < (n || 4); i++) out += '<div><div class="skeleton skeleton--img"></div><div class="skeleton skeleton--title"></div><div class="skeleton skeleton--text"></div></div>';
    return `<div class="product-grid" aria-busy="true" aria-label="Загрузка">${out}</div>`;
  }

  // ---------------------------------------------------------------- подпись денежного действия
  /**
   * Предпросмотр → пароль устройства (если ключ заблокирован) → подпись и отправка →
   * подтверждение с номером блока. Отказ от подписи закрывает шторку и оставляет форму.
   * opts: { title, rows: [[label, html]], note, confirm, danger, run: async () => receipt, success: (res) => html }
   */
  function signFlow(opts) {
    return new Promise((resolve) => {
      const rows = (opts.rows || []).map(([k, v]) => `<div class="kv-row"><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join('');
      const needPass = () => !PSH.wallet.unlocked();
      const preview = (error) => `
        <h3>${esc(opts.title)}</h3>
        ${rows ? `<div class="kv mt-3">${rows}</div>` : ''}
        ${opts.note ? `<p class="muted small mt-3">${opts.note}</p>` : ''}
        <form class="sign-form mt-4" novalidate>
          ${needPass() ? `<div class="field"><label class="field__label" for="sign-pass">Пароль этого устройства</label>
            <input class="input" id="sign-pass" type="password" autocomplete="current-password" required minlength="8">
            <div class="field__hint">Ключ хранится только в этом браузере и расшифровывается для подписи.</div></div>` : ''}
          ${error ? `<div class="field__error mt-3" role="alert">${icon('alert', 'icon--sm')} ${esc(error)}</div>` : ''}
          <button class="btn ${opts.danger ? 'btn--danger' : 'btn--brand'} btn--block mt-4" type="submit">${icon('lock')} ${esc(opts.confirm || 'Подписать и отправить')}</button>
          <button class="btn btn--ghost btn--block mt-3" type="button" data-sign="cancel">Отмена</button>
        </form>`;
      const busy = (text) => `<div class="empty" style="padding:var(--sp-6) 0">
        <div class="spinner" aria-hidden="true"></div><h3>${esc(text)}</h3>
        <p class="muted small">Не закрывайте страницу — операция исполняется в сети.</p></div>`;

      let body = sheet(preview(), { label: opts.title });
      let finished = false;
      const bind = () => {
        const form = body.querySelector('.sign-form');
        if (form) form.addEventListener('submit', submit);
        const cancel = body.querySelector('[data-sign="cancel"]');
        if (cancel) cancel.addEventListener('click', () => { closeSheet(); if (!finished) resolve(null); });
      };
      async function submit(e) {
        e.preventDefault();
        if (needPass()) {
          const pass = body.querySelector('#sign-pass').value;
          body = setSheet(busy('Расшифровываем ключ…'), true);
          try {
            await PSH.wallet.unlock(pass);
          } catch (err) {
            body = setSheet(preview(err.message), false);
            bind();
            return;
          }
        }
        body = setSheet(busy('Подписываем и отправляем…'), true);
        try {
          const res = await opts.run();
          finished = true;
          const receipt = res && res.hash ? `<div class="kv mt-3">
              <div class="kv-row"><dt>Блок</dt><dd class="num">${num(res.block)}</dd></div>
              <div class="kv-row"><dt>Хеш операции</dt><dd><code class="hash">${esc(fmt.hash(res.hash))}</code></dd></div></div>` : '';
          body = setSheet(`<div class="empty" style="padding:var(--sp-4) 0">
              <img src="assets/mascot/st-thumb.webp" alt="">
              ${badge('ok', 'Подтверждено сетью')}
              ${opts.success ? opts.success(res) : `<h3>${esc(opts.title)}</h3>`}
            </div>${receipt}
            <button class="btn btn--primary btn--block mt-4" data-sign="close">Готово</button>`, false);
          body.querySelector('[data-sign="close"]').addEventListener('click', () => closeSheet());
          resolve(res || true);
          if (opts.after) opts.after(res);
        } catch (err) {
          body = setSheet(`<div class="empty" style="padding:var(--sp-4) 0">
              <img src="assets/mascot/st-angry.webp" alt="">
              ${badge('err', 'Отклонено')}
              <h3>Операция не прошла</h3>
              <p>${esc(err.message)}</p>
              <p class="muted small">Средства не списаны. Измените данные или попробуйте ещё раз.</p>
            </div>
            <div class="row gap-3 mt-4">
              <button class="btn btn--primary grow" data-sign="retry">${icon('refresh')} Повторить</button>
              <button class="btn btn--ghost grow" data-sign="cancel">Изменить</button>
            </div>`, false);
          body.querySelector('[data-sign="retry"]').addEventListener('click', () => { body = setSheet(preview(), false); bind(); });
          body.querySelector('[data-sign="cancel"]').addEventListener('click', () => { closeSheet(); resolve(null); });
        }
      }
      bind();
    });
  }

  /** Простое подтверждение без подписи (действия демо-операторов, сброс). */
  function confirmSheet(opts) {
    return new Promise((resolve) => {
      const body = sheet(`<h3>${esc(opts.title)}</h3>
        ${opts.text ? `<p class="muted small mt-2">${opts.text}</p>` : ''}
        <div class="row gap-3 mt-6">
          <button class="btn ${opts.danger ? 'btn--danger' : 'btn--primary'} grow" data-c="yes">${esc(opts.confirm || 'Подтвердить')}</button>
          <button class="btn btn--ghost grow" data-c="no">Отмена</button>
        </div>`, { label: opts.title });
      body.querySelector('[data-c="yes"]').addEventListener('click', () => { closeSheet(); resolve(true); });
      body.querySelector('[data-c="no"]').addEventListener('click', () => { closeSheet(); resolve(false); });
    });
  }

  async function copy(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      toast((label || 'Скопировано') + '', 'ok');
    } catch (e) {
      toast('Не удалось скопировать — выделите текст вручную', 'err');
    }
  }

  PSH.ui = { icon, esc, num, psh, pshPlain, rubFromKop, fmt, badge, toast, sheet, setSheet, closeSheet, drawQR, skeletonList, skeletonCards, signFlow, confirmSheet, copy };
})();
