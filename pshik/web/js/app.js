/* ==========================================================================
   «Пшик» · запуск: блокировка вкладки, узел учебной сети, маршруты,
   оболочка навигации и обновление снимка состояния.
   ========================================================================== */
window.PSH = window.PSH || {};

(function () {
  const { icon, esc, num, toast } = PSH.ui;

  PSH.store = { phase: 'boot', progress: null, log: [], status: null, snap: null, error: null };

  /* ---------- Маршруты ---------- */
  const ROUTES = [
    { re: /^#\/login$/, screen: 'login' },
    { re: /^#\/$/, screen: 'home' },
    { re: /^#\/wallet$/, screen: 'wallet' },
    { re: /^#\/wallet\/send$/, screen: 'send' },
    { re: /^#\/wallet\/receive$/, screen: 'receive' },
    { re: /^#\/wallet\/scan$/, screen: 'scan' },
    { re: /^#\/activity$/, screen: 'activity' },
    { re: /^#\/activity\/([^/]+)$/, screen: 'receipt', key: 'id' },
    { re: /^#\/events$/, screen: 'events' },
    { re: /^#\/events\/([^/]+)$/, screen: 'event', key: 'id' },
    { re: /^#\/(?:catalog|shop)$/, screen: 'shop' },
    { re: /^#\/(?:catalog|shop)\/product\/([^/]+)$/, screen: 'shopProduct', key: 'id' },
    { re: /^#\/(?:catalog|shop)\/cart$/, screen: 'shopCart' },
    { re: /^#\/catalog\/([^/]+)$/, screen: 'product', key: 'id' },
    { re: /^#\/managed-events\/([^/]+)$/, screen: 'managedEvent', key: 'id' },
    { re: /^#\/(?:shop\/)?orders$/, screen: 'shopOrders' },
    { re: /^#\/orders\/(\d+)$/, screen: 'order', key: 'id' },
    { re: /^#\/(?:shop\/)?orders\/([^/]+)$/, screen: 'shopOrder', key: 'id' },
    { re: /^#\/join$/, screen: 'join' },
    { re: /^#\/qr$/, screen: 'studentQr' },
    { re: /^#\/profile$/, screen: 'profile' },
    { re: /^#\/inbox$/, screen: 'inbox' },
    { re: /^#\/support$/, screen: 'support' },
    { re: /^#\/operator$/, screen: 'operator' },
    { re: /^#\/operator\/([^/]+)$/, screen: 'operator', key: 'id' },
    { re: /^#\/about$/, screen: 'about' },
  ];

  const NAV = [
    { id: 'wallet', label: 'Кошелёк', icon: 'wallet', href: '#/wallet' },
    { id: 'events', label: 'События', icon: 'calendar', href: '#/events' },
    { id: 'catalog', label: 'Каталог', icon: 'store', href: '#/catalog' },
    { id: 'profile', label: 'Профиль', icon: 'user', href: '#/profile' },
  ];

  function parseHash() {
    const raw = location.hash || '#/';
    const i = raw.indexOf('?');
    const path = (i >= 0 ? raw.slice(0, i) : raw) || '#/';
    const query = {};
    if (i >= 0) {
      raw.slice(i + 1).split('&').forEach((kv) => {
        const p = kv.split('=');
        if (p[0]) query[decodeURIComponent(p[0])] = decodeURIComponent((p[1] || '').replace(/\+/g, ' '));
      });
    }
    return { path, query };
  }

  function resolve() {
    const { path, query } = parseHash();
    for (const r of ROUTES) {
      const m = path.match(r.re);
      if (m) return { screen: PSH.screens[r.screen], name: r.screen, params: { id: r.key ? decodeURIComponent(m[1]) : undefined, query }, path };
    }
    return { screen: PSH.screens.home, name: 'home', params: { query }, path: '#/' };
  }

  /* ---------- Оболочка ---------- */
  function shellHtml(active) {
    const s = PSH.store.snap;
    const M = PSH.model;
    const joined = s && M.joined();
    const unread = joined ? M.unreadCount() : 0;
    const dot = unread ? '<span class="bell__dot"></span>' : '';
    const prof = (s && s.me && s.me.profile) || PSH.wallet.profile();
    const navItems = NAV.slice(0, -1).map((n) => `<a class="nav-item ${active === n.id ? 'nav-item--active' : ''}" href="${n.href}" ${active === n.id ? 'aria-current="page"' : ''}>${icon(n.icon)} ${n.label}</a>`).join('');
    const tabs = NAV.map((n) => `<a class="tab-item ${active === n.id ? 'tab-item--active' : ''}" href="${n.href}" ${active === n.id ? 'aria-current="page"' : ''}>${icon(n.icon)}<span>${n.label}</span></a>`).join('');
    const net = s ? `<span class="net-pill"><span class="net-pill__dot"></span>блок ${num(s.block)}</span>`
      : `<span class="net-pill net-pill--wait"><span class="net-pill__dot"></span>сеть запускается</span>`;
    return `
      <aside class="rail">
        <a class="rail__logo" href="#/"><img src="assets/mascot/leaf-green.png" alt=""><span class="rail__word">Пшик<small>ИРИТ–РТФ</small></span></a>
        <nav class="rail__nav" aria-label="Основные разделы">${navItems}</nav>
        <div class="rail__foot">
          ${net}
          ${joined ? `<a class="nav-item bell" href="#/inbox">${icon('bell')} Уведомления${dot}</a>` : ''}
          ${joined ? `<a class="rail__profile" href="#/profile"><span class="avatar"><img src="assets/mascot/leaf-green.png" alt=""></span>
              <span class="grow"><b class="small">${esc(prof && prof.name ? prof.name : 'Участник')}</b><span class="micro" style="display:block;opacity:.7">${esc((prof && prof.group) || 'ИРИТ–РТФ')}</span></span>${icon('chevronRight', 'icon--sm')}</a>`
            : `<a class="btn btn--brand btn--block" href="#/join">${icon('wallet', 'icon--sm')} Открыть кошелёк</a>`}
        </div>
      </aside>
      <div class="main">
        <header class="topbar">
          <a class="topbar__logo" href="#/"><img src="assets/mascot/leaf-green.png" alt=""> Пшик</a>
          <span class="spacer"></span>
          ${net}
          ${joined ? `<a class="btn-icon bell" href="#/inbox" aria-label="Уведомления">${icon('bell')}${dot}</a>
            <a href="#/profile" class="avatar" aria-label="Профиль"><img src="assets/mascot/leaf-green.png" alt=""></a>`
            : '<a class="btn btn--brand btn--sm" href="#/login">Войти</a>'}
        </header>
        <main id="app" tabindex="-1"></main>
        <footer class="site-foot"><div class="container small muted">
          «Пшик» · учебная сеть ИРИТ–РТФ УрФУ · листики не имеют денежной стоимости ·
          <a href="#/about">Как устроена сеть</a> · <a href="/admin/">Вход для администратора</a>
        </div></footer>
      </div>
      <nav class="tabbar" aria-label="Основные разделы">${tabs}</nav>`;
  }

  /* ---------- Служебные экраны ---------- */
  function bootHtml() {
    const st = PSH.store;
    const p = st.progress;
    const pct = p && p.step && p.step.total ? Math.round((100 * p.step.done) / p.step.total) : null;
    return `<div class="auth-wrap"><div class="auth-card boot-card">
      <img class="auth-card__logo" src="assets/mascot/st-juggle.webp" alt="">
      <h1 style="font-size:var(--fs-h2)">Запускаем учебную сеть</h1>
      <p class="muted small mt-2">Подключаемся к общему узлу на этом компьютере. ${pct != null ? 'При первом запуске совет выпускает казну, организатор публикует программы, партнёр — каталог.' : ''}</p>
      ${pct != null ? `<div class="progress mt-4" role="progressbar" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><div class="progress__fill" style="width:${pct}%"></div></div>` : '<div class="spinner mt-4" aria-hidden="true"></div>'}
      <p class="small mt-3" aria-live="polite">${esc(p ? p.text : 'Загружаем узел…')}</p>
      ${st.log.length ? `<div class="join-log mt-3">${st.log.slice(-5).map((l) => `<div class="join-log__row">${icon('check', 'icon--sm')} ${esc(l)}</div>`).join('')}</div>` : ''}
    </div></div>`;
  }

  function elsewhereHtml() {
    return `<div class="auth-wrap"><div class="auth-card">
      <img class="auth-card__logo" src="assets/mascot/st-wow.webp" alt="">
      <h1 style="font-size:var(--fs-h2)">«Пшик» открыт в другой вкладке</h1>
      <p class="muted mt-2">Узел учебной сети работает в одной вкладке, чтобы две копии не записали разные блоки. Перенесите сессию сюда — другая вкладка остановится.</p>
      <button class="btn btn--brand btn--block mt-6" data-action="take-over">Открыть здесь</button></div></div>`;
  }

  function errorHtml() {
    return `<div class="auth-wrap"><div class="auth-card">
      <img class="auth-card__logo" src="assets/mascot/st-faint.webp" alt="">
      <h1 style="font-size:var(--fs-h2)">Учебная сеть не запустилась</h1>
      <p class="muted mt-2">${esc(PSH.store.error || 'Неизвестная ошибка')}</p>
      <p class="muted small mt-2">Проверьте, что окно локального сервера открыто.</p>
      <div class="row gap-3 mt-6"><button class="btn btn--primary grow" data-action="reload">Перезапустить</button>
      </div></div></div>`;
  }

  /* ---------- Рендер ---------- */
  let current = null;
  let deferred = false;
  let paintedPath = null;

  function editing() {
    const a = document.activeElement;
    const app = document.getElementById('app');
    return a && app && app.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && a.type !== 'checkbox';
  }

  function paint() {
    if (parseHash().path === '#/explorer') {
      location.replace('/admin/' + location.hash.replace(/^#\/explorer/, '#explorer'));
      return;
    }
    const route = resolve();
    const st = PSH.store;
    let screen = route.screen;
    let html;
    if (st.phase === 'elsewhere') html = elsewhereHtml();
    else if (st.phase === 'error') html = errorHtml();
    else if (!st.snap) html = bootHtml();
    if (!html && screen.auth && !PSH.model.joined()) {
      location.replace('#/join?next=' + encodeURIComponent(location.hash));
      return;
    }
    document.body.className = !html && screen.theme === 'wallet' ? 'page--wallet' : '';
    document.title = (screen.title && !html ? screen.title + ' · ' : '') + 'Пшик';
    document.querySelector('.app').innerHTML = shellHtml(html ? '' : screen.nav || '');
    const app = document.getElementById('app');
    if (current && current.screen && current.screen.unmount && current.screen !== screen) current.screen.unmount();
    current = { screen: html ? null : screen };
    if (html) {
      app.innerHTML = html;
      paintedPath = null;
      return;
    }
    const fresh = route.path !== paintedPath;
    paintedPath = route.path;
    const y = window.scrollY;
    try {
      app.innerHTML = screen.render(route.params);
      // Анимация появления — только при переходе на новый экран, не при обновлении данных.
      if (!fresh) {
        app.querySelectorAll('.page-enter').forEach((el) => el.classList.remove('page-enter'));
        window.scrollTo(0, y);
      }
      if (screen.mount) screen.mount(app, route.params);
    } catch (e) {
      console.error(e);
      app.innerHTML = PSH.comp.notFound('Экран не открылся: ' + e.message, '#/', 'На главную');
    }
  }

  /** Перерисовка. soft — фоновое обновление: не мешаем вводу и открытой шторке. */
  PSH.render = function (soft) {
    if (soft && current?.screen === PSH.screens.studentQr && PSH.model.joined()) return;
    if (soft && document.querySelector('[data-form="join"], #login-form')) return;
    if (soft && (editing() || document.querySelector('.sheet-overlay'))) {
      deferred = true;
      return;
    }
    deferred = false;
    paint();
  };

  document.addEventListener('focusout', () => setTimeout(() => { if (deferred && !editing()) PSH.render(true); }, 50));
  document.addEventListener('click', () => setTimeout(() => { if (deferred && !document.querySelector('.sheet-overlay') && !editing()) PSH.render(true); }, 300));

  let lastPath = null;
  function onRoute() {
    const path = parseHash().path;
    const changed = path !== lastPath;
    lastPath = path;
    paint();
    if (changed) window.scrollTo(0, 0);
  }

  /* ---------- Обновление снимка ---------- */
  let inflight = null;
  let again = false;
  PSH.refresh = async function (soft) {
    if (inflight) {
      again = true;
      return inflight;
    }
    inflight = (async () => {
      do {
        again = false;
        PSH.store.snap = await PSH.node.call('snapshot', PSH.wallet.address() || null);
      } while (again);
    })();
    try {
      await inflight;
    } finally {
      inflight = null;
    }
    PSH.render(soft);
  };

  PSH.resetNetwork = async function () {
    PSH.store.snap = null;
    PSH.store.phase = 'boot';
    PSH.store.progress = { text: 'Удаляем учебную сеть…' };
    PSH.render();
    try {
      await PSH.node.call('reset');
    } catch (e) { /* узел мог уже остановиться */ }
    PSH.node.stop();
    location.reload();
  };

  /* ---------- Действия ---------- */
  PSH.actions = PSH.actions || {};
  PSH.actions.reload = () => location.reload();
  PSH.actions['hard-reset'] = async () => {
    try {
      if (!PSH.node.running) PSH.node.start();
      await PSH.node.call('reset');
    } catch (e) {
      ['pshik-node-v2'].forEach((n) => indexedDB.deleteDatabase(n));
    }
    location.reload();
  };
  PSH.actions['take-over'] = async () => {
    PSH.store.phase = 'boot';
    PSH.render();
    await PSH.node.acquire(true);
    await new Promise((r) => setTimeout(r, 400));
    start();
  };

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    const fn = PSH.actions[el.dataset.action];
    if (!fn) return;
    if (el.tagName === 'A' && el.getAttribute('href') === '#') e.preventDefault();
    if (el.getAttribute('aria-disabled') === 'true') {
      e.preventDefault();
      return;
    }
    fn(el, e);
  });

  /* ---------- Запуск ---------- */
  async function start() {
    const st = PSH.store;
    st.phase = 'boot';
    st.log = [];
    PSH.node.on('progress', (p) => {
      if (st.phase !== 'boot') return;
      if (st.progress && st.progress.step && st.progress.text !== p.text) st.log.push(st.progress.text);
      st.progress = p;
      if (!st.snap) PSH.render();
    });

    PSH.node.on('stolen', () => {
      st.phase = 'elsewhere';
      st.snap = null;
      PSH.render();
    });
    PSH.node.on('crash', (e) => {
      st.phase = 'error';
      st.error = e.message;
      PSH.render();
    });
    try {
      const artifact = await (await fetch('contract.json?v=' + encodeURIComponent(version()), { cache: 'no-cache' })).json();
      PSH.node.start();
      st.status = await PSH.node.call('init');
      PSH.wallet.configure(artifact.abi, st.status.contract);
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
      try {
        const r = await PSH.wallet.resumePending();
        if (r) toast(`Неотправленная операция подтверждена · блок ${r.block}`, 'ok');
      } catch (e) {
        toast('Отложенная операция не прошла: ' + e.message, 'err');
      }
      await PSH.refresh();
      st.phase = 'ready';
      PSH.render();
      if (PSH.wallet.has() && !PSH.model.joined()) toast('Для доступа к кошельку войдите в свой аккаунт');
    } catch (e) {
      console.error(e);
      st.phase = 'error';
      st.error = e.message;
      PSH.render();
    }
  }

  function version() {
    const m = document.querySelector('meta[name="pshik-version"]');
    return m ? m.content : 'dev';
  }

  setInterval(() => {
    if (PSH.store.phase === 'ready' && document.visibilityState === 'visible') PSH.refresh(true).catch(() => {});
  }, 20000);

  window.addEventListener('hashchange', onRoute);
  if (!location.hash) history.replaceState(null, '', '#/');

  (async () => {
    paint();
    const mine = await PSH.node.acquire(false);
    if (!mine) {
      PSH.store.phase = 'elsewhere';
      PSH.render();
      return;
    }
    start();
  })();
})();

