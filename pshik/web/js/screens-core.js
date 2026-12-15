/* ==========================================================================
   «Пшик» · экраны: главная, кошелёк, перевод, получение, оплата по коду,
   история операций и квитанция. Все суммы — из контракта учебной сети.
   ========================================================================== */
window.PSH = window.PSH || {};
PSH.screens = PSH.screens || {};
PSH.actions = PSH.actions || {};
PSH.comp = PSH.comp || {};
PSH.uiState = PSH.uiState || {};

(function () {
  const { icon, esc, num, pshPlain, fmt, badge, toast, sheet, closeSheet, drawQR, signFlow, copy } = PSH.ui;
  const M = PSH.model;
  const snap = () => PSH.store.snap;
  const op = () => ethers.hexlify(ethers.randomBytes(32));

  /* ================= Общие компоненты ================= */

  PSH.comp.txRow = function (e) {
    const d = M.describe(e);
    const status = d.status === 'wait' ? badge('wait', 'К выдаче') : '';
    return `<a class="tx-row" href="${d.href}">
      <span class="tx-row__icon tx-row__icon--${d.dir}">${icon(d.icon)}</span>
      <span class="grow">
        <span class="tx-row__title">${esc(d.title)}</span>
        <span class="tx-row__meta">${esc(d.meta)} · ${esc(d.dateLabel)}</span>
      </span>
      <span class="tx-row__right">
        <span class="tx-row__sum sum--${d.dir}">${d.dir === 'in' ? '+' : '−'}${num(d.sum)} PSH</span>
        ${status}
      </span>
    </a>`;
  };

  PSH.comp.eventCard = function (ev) {
    const shapeCls = ev.shape === 'tall' ? ' event-card--tall' : ev.shape === 'wide' ? ' event-card--wide' : '';
    const bm = M.bookmarks().includes(ev.key);
    const enrolled = ev.my && ev.my.role;
    const tag = enrolled ? badge('ok', ev.my.paid ? 'Начислено' : 'Вы записаны') : ev.rewarded ? badge('green', 'С наградой') : badge('outline', 'Анонс партнёра');
    return `<article class="event-card${shapeCls}">
      <a class="card-link" href="#/events/${ev.key}" tabindex="-1" aria-hidden="true">
        <img class="event-card__img" src="${ev.cover}" alt="" loading="lazy">
      </a>
      <span class="event-card__badge">${tag}</span>
      <button class="event-card__book${bm ? ' event-card__book--on' : ''}" data-action="toggle-bookmark" data-key="${ev.key}"
        aria-label="${bm ? 'Убрать из закладок' : 'Добавить в закладки'}: ${esc(ev.title)}" aria-pressed="${bm}">${icon('bookmark')}</button>
      <a class="card-link event-card__body" href="#/events/${ev.key}">
        <span class="event-card__title">${esc(ev.title)}</span>
        <span class="event-card__meta">${icon('calendar', 'icon--sm')} ${esc(ev.dateLabel)}</span>
        <span class="event-card__meta">${icon('home', 'icon--sm')} ${esc(ev.place)}</span>
        ${ev.rewardLabel ? `<span class="row gap-2"><span class="badge badge--wait">${icon('leaf')}${esc(ev.rewardLabel)}</span></span>` : ''}
      </a>
    </article>`;
  };

  PSH.comp.productCard = function (p) {
    const price = p.mixed ? `до ${p.maxDiscount} PSH <small>+ ₽ по чеку</small>` : `${num(p.price)} PSH`;
    return `<a class="product-card${p.inStock ? '' : ' product-card--sold'}" href="${esc(p.href || '#/catalog/' + p.key)}">
      ${p.img ? `<img class="product-card__img" src="${esc(p.img)}" alt="" loading="lazy">` : ''}
      <span class="product-card__title">${esc(p.title)}</span>
      <span class="product-card__price">${price}</span>
      <span>${p.inStock ? badge('outline', p.stockLabel) : badge('err', 'Закончился')}</span>
    </a>`;
  };

  PSH.comp.breadcrumb = function (href, label) {
    return `<a class="breadcrumb" href="${href}">${icon('arrowLeft', 'icon--sm')} ${esc(label)}</a>`;
  };

  PSH.comp.loading = function () {
    return `<div class="page"><div class="container">
      <div class="skeleton skeleton--title" style="width:40%;height:34px"></div>
      <div class="skeleton skeleton--text" style="width:64%"></div>
      <div class="mt-6">${PSH.ui.skeletonCards(4)}</div></div></div>`;
  };

  PSH.comp.notFound = function (title, href, label) {
    return `<div class="page"><div class="container"><div class="empty">
      <img src="assets/mascot/st-faint.webp" alt=""><h3>${esc(title)}</h3>
      <a class="btn btn--soft" href="${href}">${esc(label)}</a></div></div></div>`;
  };



  /* ================= ГЛАВНАЯ ================= */

  PSH.screens.home = {
    title: 'Пшик — твой вклад виден',
    nav: 'home',
    render() {
      const s = snap();
      const joined = M.joined();
      const now = s ? s.time : Date.now() / 1000;
      const events = M.programs().filter((e) => !e.hidden && e.last > now).sort((a, b) => a.first - b.first).slice(0, 3);
      const products = M.items().filter((p) => !p.hidden && p.inStock).slice(0, 4);
      return `<div class="page page-enter">
        <div class="container">
          <section class="hero">
            <div class="hero__leafs" aria-hidden="true">
              <img class="hero__leaf hero__leaf--1" src="assets/mascot/st-wave.webp" alt="">
              <img class="hero__leaf hero__leaf--2" src="assets/mascot/leaf-green.png" alt="">
              <img class="hero__leaf hero__leaf--3" src="assets/mascot/st-sparkle.webp" alt="">
            </div>
            <div class="hero__inner">
              ${joined ? `<div class="hero__balance">${icon('leaf', 'icon--sm')} Доступно ${pshPlain(s.me.balance)} · резерв ${num(s.me.held)}</div>` : ''}
              <h1 class="hero__slogan">Твой вклад <em>виден</em></h1>
              <p class="hero__text">За подтверждённое участие в жизни института ты получаешь листики — PSH.
                Плати ими в каталоге кампуса, переводи друзьям и покупай НКИ за 300 PSH.</p>
              <div class="hero__actions">
                ${joined
                  ? `<a class="btn btn--brand" href="#/wallet">${icon('wallet')} Мой кошелёк</a>`
                  : `<a class="btn btn--brand" href="#/join?next=${encodeURIComponent('#/wallet')}">${icon('wallet')} Открыть кошелёк</a>`}
                <a class="btn btn--ghost" href="#how" data-action="scroll-how">Как это работает</a>
              </div>
              <p class="hero__note mt-4">Закрытая сеть ИРИТ–РТФ УрФУ · 1 PSH = 1 листик</p>
            </div>
          </section>

          <div class="section-head" id="how"><h2>${icon('sparkles')} Как это работает</h2></div>
          <div class="steps">
            <div class="step-card"><span class="step-card__num">1</span>
              <h3>Участвуй</h3>
              <p class="muted">События, волонтёрство, мастер-классы. Организатор подтверждает твоё время.</p></div>
            <div class="step-card"><span class="step-card__num">2</span>
              <h3>Получай листики</h3>
              <p class="muted">6 PSH за час участия, 10 — волонтёру, 14 — ведущему. Начисление привязано к событию и правилу.</p></div>
            <div class="step-card"><span class="step-card__num">3</span>
              <h3>Трать и побеждай</h3>
              <p class="muted">Каталог кампуса, переводы друзьям и НКИ за 300 PSH.</p></div>
          </div>

          <div class="section-head"><h2>${icon('calendar')} Ближайшие события</h2><a href="#/events">Вся афиша</a></div>
          <div class="h-scroll">${events.map((e) => PSH.comp.eventCard(e)).join('')}</div>

          <div class="section-head"><h2>${icon('store')} Из каталога кампуса</h2><a href="#/catalog">Весь каталог</a></div>
          <div class="h-scroll">${products.map((p) => PSH.comp.productCard(p)).join('')}</div>

          <div class="section-head"><h2>${icon('cube')} Под капотом</h2><a href="#/about">Как устроена сеть</a></div>
          <div class="card net-card">
            <div class="net-card__grid">
              <div><div class="stat__label">Сеть</div><div class="net-card__value">QBFT-демо · ${s ? s.chainId : '734903'}</div></div>
              <div><div class="stat__label">Высота</div><div class="net-card__value num">${s ? 'блок ' + num(s.block) : '—'}</div></div>
              <div><div class="stat__label">Выпуск</div><div class="net-card__value num">${s ? pshPlain(s.stats.supply) : '—'}</div></div>
              <div><div class="stat__label">Инвариант выпуска</div><div class="net-card__value">${s ? (s.stats.audit ? badge('ok', 'сходится') : badge('err', 'расхождение')) : '—'}</div></div>
            </div>
            <p class="muted small mt-4">Учебная сеть с контрактом LeafEconomy работает на общем локальном сервере: блоки, подписи и квитанции настоящие,
              роли совета, организатора и партнёра исполняет демо-узел. Данные хранятся только на этом устройстве.</p>
            <div class="row gap-3 wrap mt-4">
              <a class="btn btn--ghost btn--sm" href="#/operator">${icon('users', 'icon--sm')} Кабинет демо-ролей</a>
            </div>
          </div>

          <div class="feedback mt-8">
            <img src="assets/mascot/st-thumb.webp" alt="" style="width:72px">
            <div class="grow">
              <h3>«Пшик» — студенческий кошелёк ИРИТ–РТФ</h3>
              <p class="muted small">Вопросы и предложения — в поддержку. Слоган проекта: «Твой вклад виден».</p>
            </div>
            <a class="btn btn--soft btn--sm" href="#/support">Поддержка</a>
          </div>
        </div>
      </div>`;
    },
  };

  PSH.actions['scroll-how'] = function (el, e) {
    e.preventDefault();
    const target = document.getElementById('how');
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  /* ================= КОШЕЛЁК ================= */

  PSH.screens.wallet = {
    title: 'Кошелёк',
    nav: 'wallet',
    theme: 'wallet',
    auth: true,
    render() {
      const s = snap();
      const me = s.me;
      const holds = M.holds();
      const pending = M.pendingReports();
      const upcoming = M.myEnrollments().filter((p) => !p.hidden && !p.my.paid && p.last > s.time).sort((a, b) => a.first - b.first)[0];
      const reward = s.rewards[s.rewards.length - 1];
      const rewardProgram = reward ? M.programs()[reward.program] : null;
      const rewardReport = rewardProgram && rewardProgram.my && rewardProgram.my.report;
      const rewardEntry = reward ? s.history.find((h) => h.tx === reward.tx) : null;
      const events = M.programs().filter((e) => !e.hidden && e.last > s.time && !(e.my && e.my.role)).slice(0, 3);

      const card = `
        <div class="psh-card">
          <div class="psh-card__pattern" aria-hidden="true"></div>
          <div class="psh-card__row">
            <div class="psh-card__brand"><img src="assets/mascot/leaf-white1.png" alt=""> Пшик</div>
            ${me.active ? badge('wait', 'Сеть работает · блок ' + num(s.block)) : badge('err', 'Участие приостановлено')}
          </div>
          <div class="psh-card__label">Доступно сейчас</div>
          <div class="psh-card__amount" data-testid="balance">${num(me.balance)} <small>PSH</small></div>
          <div class="psh-card__foot">
            <div>
              <div class="psh-card__chip">${icon('lock', 'icon--sm')} Резерв ${num(me.held)} PSH</div>
              <div class="micro mt-2" style="opacity:.85">Всего ${num(me.balance + me.held)} PSH · ${esc(fmt.short(me.address))}</div>
            </div>
            <img class="psh-card__mascot" src="assets/mascot/st-coins.webp" alt="">
          </div>
        </div>`;

      const breakdown = `
        <div class="balance-break">
          <div class="balance-item balance-item--accent">
            <div class="balance-item__label">${icon('leaf', 'icon--sm')} Доступно</div>
            <div class="balance-item__value">${num(me.balance)} PSH</div>
            <div class="balance-item__hint">на покупки, переводы</div>
          </div>
          <a class="balance-item" href="#" data-action="open-reserve-sheet">
            <div class="balance-item__label">${icon('lock', 'icon--sm')} Резерв</div>
            <div class="balance-item__value">${num(me.held)} PSH</div>
            <div class="balance-item__hint">заказы · нажмите, чтобы раскрыть</div>
          </a>
          <button type="button" class="balance-item wallet-id" data-action="copy-address" aria-label="Скопировать ID кошелька"><span class="balance-item__label">ID кошелька · скопировать</span><code>${esc(me.address)}</code></button>
        </div>`;

      const quick = `
        <div class="quick-actions">
          <a class="quick-action" href="#/wallet/send">${icon('send')}<span>Перевести</span></a>
          <a class="quick-action" href="#/wallet/receive">${icon('receive')}<span>Получить</span></a>
          <a class="quick-action quick-action--desk" href="#/wallet/scan">${icon('scan')}<span>Оплатить</span></a>
          <a class="quick-action" href="#/activity">${icon('doc')}<span>История</span></a>
        </div>`;

      let nowCard = '';
      if (pending.length) {
        const p = pending[0];
        nowCard = `<a class="now-card" href="#/events/${p.key}">
          <span class="now-card__pulse" aria-hidden="true"></span>
          <div class="grow"><h3>${esc(p.short)} · табель на проверке</h3>
            <p class="small muted">Предварительно ${p.my.report.expected} PSH · организатор подтвердит время</p></div>
          ${badge('wait', 'На проверке')}</a>`;
      } else if (upcoming) {
        nowCard = `<a class="now-card" href="#/events/${upcoming.key}">
          <span class="now-card__pulse" aria-hidden="true"></span>
          <div class="grow"><h3>${esc(upcoming.short)} · ${esc(upcoming.dateLabel)}</h3>
            <p class="small muted">${esc(PSH.seed.roles[upcoming.my.role].name)} · ${upcoming.rate[upcoming.my.role]} PSH/ч · после программы отметьте время</p></div>
          ${badge('ok', 'Вы записаны')}</a>`;
      } else {
        nowCard = `<a class="now-card" href="#/events">
          <span class="now-card__pulse" aria-hidden="true"></span>
          <div class="grow"><h3>Ближайшие события с наградой</h3>
            <p class="small muted">Запишитесь — и листики придут после подтверждения организатором</p></div>
          ${badge('green', 'Афиша')}</a>`;
      }

      const accrual = reward && rewardProgram ? `
        <div class="accrual">
          <button class="accrual__head" data-action="toggle-accrual" aria-expanded="false">
            <span class="tx-row__icon tx-row__icon--in">${icon('sparkles')}</span>
            <span class="grow">
              <span class="tx-row__title">Начислено +${reward.amount} PSH</span>
              <span class="tx-row__meta">${esc(rewardProgram.short)} · ${esc(fmt.dateTime(reward.time))}</span>
            </span>
            ${badge('ok', 'Подтверждено')}
            ${icon('chevronRight')}
          </button>
          <div class="accrual__body" hidden>
            <div class="kv">
              <div class="kv-row"><dt>Событие</dt><dd>${esc(rewardProgram.title)}</dd></div>
              <div class="kv-row"><dt>Подтверждено времени</dt><dd>${fmt.duration(reward.seconds)} (${Math.floor(reward.seconds / 60)} минут)</dd></div>
              ${rewardReport ? `<div class="kv-row"><dt>Правило</dt><dd>${esc(PSH.seed.roles[rewardReport.role].name)} · ${rewardProgram.rate[rewardReport.role]} PSH за час</dd></div>
              <div class="kv-row"><dt>Расчёт</dt><dd>${Math.floor(reward.seconds / 60)} × ${rewardProgram.rate[rewardReport.role]} PSH/ч ÷ 60 = <b>${reward.amount} PSH</b></dd></div>` : ''}
              <div class="kv-row"><dt>Блок</dt><dd class="num">${num(reward.block)}</dd></div>
            </div>
            ${rewardEntry ? `<a class="btn btn--soft btn--sm" href="#/activity/${encodeURIComponent(rewardEntry.id)}">${icon('doc', 'icon--sm')} Открыть квитанцию</a>` : ''}
          </div>
        </div>` : '';

      const ops = `
        <div class="card card--glass">
          <div class="row-2 mb-4"><h3>Последние операции</h3><a class="small" href="#/activity" style="color:var(--yellow)">Все операции</a></div>
          ${s.history.length ? `<div class="list">${s.history.slice(0, 6).map((t) => PSH.comp.txRow(t)).join('')}</div>` : '<p class="muted small">Операций пока нет.</p>'}
        </div>`;

      const aside = `
        <div class="split__aside">
          <div class="card card--glass">
            <h3 class="mb-2">Резерв · ${num(me.held)} PSH</h3>
            ${holds.length ? `<div class="kv">${holds.map((r) => `<div class="kv-row"><dt><a href="${r.href}" style="color:var(--yellow)">${esc(r.label)}</a></dt><dd>${r.sum} PSH</dd></div>`).join('')}</div>`
              : '<p class="muted small">Сейчас ничего не зарезервировано.</p>'}
          </div>
          <div class="card card--glass">
            <h3 class="mb-2">Ожидается</h3>
            ${pending.length ? pending.map((p) => `<div class="row-2 mt-2"><div><div class="muted small">${esc(p.short)} · предварительно</div><b class="num">+${p.my.report.expected} PSH</b></div>${badge('wait', 'На проверке')}</div>`).join('')
              : '<p class="muted small">Отметьте время после события — организатор подтвердит интервал, и начисление появится в истории.</p>'}
          </div>
          <div class="card card--glass">
            <h3 class="mb-2">Ближайшая запись</h3>
            ${upcoming ? `<p class="small">${esc(upcoming.short)} · ${esc(upcoming.dateLabel)}</p><a class="btn btn--soft btn--sm mt-3" href="#/events/${upcoming.key}">Открыть событие</a>`
              : '<p class="small">Вы пока никуда не записаны.</p><a class="btn btn--soft btn--sm mt-3" href="#/events">Афиша</a>'}
          </div>
        </div>`;

      return `<div class="page page-enter">
        <div class="container">
          <div class="page-head">
            <div>
              <h1>Кошелёк</h1>
              <p class="page-head__sub muted">Привет, ${esc(M.firstName())}! Здесь видно, сколько PSH доступно и за что они начислены.</p>
            </div>
            <a class="btn-icon bell" href="#/inbox" aria-label="Уведомления">${icon('bell')}${M.unreadCount() ? '<span class="bell__dot"></span>' : ''}</a>
          </div>
          <div class="split split--even">
            <div class="col gap-4">
              ${card}${breakdown}${quick}${nowCard}${accrual}${ops}
              ${events.length ? `<div class="card card--glass">
                <div class="row-2 mb-4"><h3>Из афиши для тебя</h3><a class="small" href="#/events" style="color:var(--yellow)">Все события</a></div>
                <div class="h-scroll">${events.map((e) => PSH.comp.eventCard(e)).join('')}</div>
              </div>` : ''}
            </div>
            ${aside}
          </div>
        </div>
      </div>`;
    },
  };

  PSH.actions['toggle-accrual'] = function (el) {
    const body = el.parentElement.querySelector('.accrual__body');
    const open = body.hasAttribute('hidden');
    body.toggleAttribute('hidden', !open);
    el.setAttribute('aria-expanded', String(open));
  };

  PSH.actions['open-reserve-sheet'] = function (el, e) {
    if (e) e.preventDefault();
    const s = snap();
    const holds = M.holds();
    sheet(`<img class="reserve-art" src="assets/mascot/st-coins.webp" alt=""><h3>Резерв · ${num(s.me.held)} PSH</h3>
      <p class="muted small">Эти PSH отложены на заказы. При выдаче товара они перейдут партнёру, а при отмене вернутся в кошелёк.</p>
      ${holds.length ? `<div class="kv mt-4">${holds.map((r) => `<div class="kv-row"><dt><a href="${r.href}" data-action="close-sheet">${esc(r.label)}</a></dt><dd>${r.sum} PSH</dd></div>`).join('')}</div>` : '<p class="mt-4">Сейчас ничего не зарезервировано.</p>'}
      <div class="row gap-3 mt-6">
        <a class="btn btn--primary grow" href="#/orders" data-action="close-sheet">Мои заказы</a>
        <button class="btn btn--ghost grow" data-action="close-sheet">Закрыть</button>
      </div>`, { label: 'Резерв' });
  };

  PSH.actions['close-sheet'] = function () {
    closeSheet();
  };

  /* ================= ПЕРЕВОД ================= */

  PSH.uiState.send = { step: 1, to: null, amount: 5, manual: '' };

  function recipients() {
    const s = snap();
    return s.peers.filter((p) => p.address.toLowerCase() !== s.me.address.toLowerCase());
  }

  PSH.screens.send = {
    title: 'Перевод PSH',
    nav: 'wallet',
    theme: 'wallet',
    auth: true,
    render(params) {
      const d = PSH.uiState.send;
      const s = snap();
      const q = params.query || {};
      if (q.to && ethers.isAddress(q.to) && d.step === 1) {
        d.to = { address: ethers.getAddress(q.to), name: M.peerName(q.to), group: '' };
        d.step = 2;
      }
      let body;
      if (d.step === 1) {
        body = `
          <h2>Кому переводим?</h2>
          <p class="muted mt-2">Переводы доступны только участникам закрытой сети: контракт проверит допуск обоих адресов.</p>
          <div class="list mt-4">
            ${recipients().map((r) => `<button class="tx-row" data-action="send-pick" data-to="${r.address}">
              <span class="avatar"><img src="assets/mascot/leaf-green.png" alt=""></span>
              <span class="grow"><span class="tx-row__title">${esc(r.name)}</span><span class="tx-row__meta">${esc(r.group)} · ${r.active ? 'допущен(а)' : 'участие приостановлено'} · ${esc(fmt.short(r.address))}</span></span>
              ${icon('chevronRight')}
            </button>`).join('')}
          </div>
          <div class="card card--glass mt-6">
            <h3>Адрес вручную</h3>
            <p class="muted small mt-2">Вставьте адрес участника сети (0x…). Адрес вне реестра контракт отклонит.</p>
            <form class="row gap-3 mt-3 wrap" data-form="send-manual">
              <input class="input grow" id="send-manual" placeholder="0x…" aria-label="Адрес получателя" value="${esc(d.manual)}" autocomplete="off" spellcheck="false">
              <button class="btn btn--soft btn--sm" type="submit">Продолжить</button>
            </form>
          </div>`;
      } else if (d.step === 2) {
        body = `
          <a class="breadcrumb" href="#" data-action="send-back">${icon('arrowLeft', 'icon--sm')} Назад</a>
          <h2>Сумма перевода</h2>
          <p class="muted mt-2">Получатель: <b>${esc(d.to.name)}</b> · ${esc(fmt.short(d.to.address))}</p>
          <div class="field mt-6">
            <input class="input input--big num" id="send-amount" inputmode="numeric" value="${d.amount}" aria-label="Сумма в PSH" autocomplete="off">
            <div class="field__hint">Доступно ${num(s.me.balance)} PSH · целые листики, минимум 1 PSH</div>
          </div>
          <div class="row gap-2 wrap mt-4">
            ${[5, 10, 20, 50].map((v) => `<button class="chip" data-action="send-chip" data-v="${v}">${v} PSH</button>`).join('')}
            <button class="chip" data-action="send-chip" data-v="${s.me.balance}">Всё</button>
          </div>
          <button class="btn btn--brand btn--block mt-8" data-action="send-next">Проверить перевод</button>`;
      } else {
        body = `
          <a class="breadcrumb" href="#" data-action="send-back">${icon('arrowLeft', 'icon--sm')} Назад</a>
          <h2>Проверьте перевод</h2>
          <div class="card card--glass mt-4">
            <div class="kv">
              <div class="kv-row"><dt>Получатель</dt><dd>${esc(d.to.name)}</dd></div>
              <div class="kv-row"><dt>Адрес</dt><dd><code class="hash">${esc(fmt.short(d.to.address))}</code></dd></div>
              <div class="kv-row"><dt>Сумма</dt><dd class="num">${num(d.amount)} PSH</dd></div>
              <div class="kv-row"><dt>Комиссия</dt><dd>0 PSH</dd></div>
              <div class="kv-row"><dt>После перевода</dt><dd class="num">доступно ${num(s.me.balance - d.amount)} PSH</dd></div>
            </div>
          </div>
          <button class="btn btn--brand btn--block mt-6" data-action="send-submit">${icon('lock')} Подписать и отправить</button>
          <button class="btn btn--ghost btn--block mt-3" data-action="send-back">Изменить</button>`;
      }
      return `<div class="page page-enter">
        <div class="container" style="max-width:560px">
          ${PSH.comp.breadcrumb('#/wallet', 'Кошелёк')}
          <div class="card card--glass">${body}</div>
        </div>
      </div>`;
    },
    mount(root) {
      const amount = root.querySelector('#send-amount');
      if (amount) amount.addEventListener('input', (e) => {
        PSH.uiState.send.amount = Math.max(0, parseInt(e.target.value.replace(/\D/g, ''), 10) || 0);
      });
      const manual = root.querySelector('[data-form="send-manual"]');
      if (manual) manual.addEventListener('submit', (e) => {
        e.preventDefault();
        const v = root.querySelector('#send-manual').value.trim();
        PSH.uiState.send.manual = v;
        if (!ethers.isAddress(v)) return toast('Это не адрес сети: ожидается 0x и 40 шестнадцатеричных символов', 'err');
        const a = ethers.getAddress(v);
        if (a.toLowerCase() === snap().me.address.toLowerCase()) return toast('Нельзя перевести самому себе', 'err');
        PSH.uiState.send.to = { address: a, name: M.peerName(a), group: '' };
        PSH.uiState.send.step = 2;
        PSH.render();
      });
    },
  };

  PSH.actions['send-pick'] = function (el) {
    const r = recipients().find((x) => x.address === el.dataset.to);
    PSH.uiState.send.to = { address: r.address, name: r.name, group: r.group };
    PSH.uiState.send.step = 2;
    PSH.render();
  };
  PSH.actions['send-chip'] = function (el) {
    PSH.uiState.send.amount = parseInt(el.dataset.v, 10) || 0;
    PSH.render();
  };
  PSH.actions['send-back'] = function (el, e) {
    if (e) e.preventDefault();
    const d = PSH.uiState.send;
    d.step = Math.max(1, d.step - 1);
    PSH.render();
  };
  PSH.actions['send-next'] = function () {
    const d = PSH.uiState.send;
    const s = snap();
    if (d.amount < 1) return toast('Минимальная сумма — 1 PSH', 'err');
    if (d.amount > s.me.balance) return toast(`Доступно только ${s.me.balance} PSH`, 'err');
    d.step = 3;
    PSH.render();
  };
  PSH.actions['send-submit'] = async function () {
    const d = PSH.uiState.send;
    const s = snap();
    const operation = op();
    const res = await signFlow({
      title: `Перевод ${d.amount} PSH`,
      rows: [['Получатель', esc(d.to.name)], ['Сумма', `${num(d.amount)} PSH`], ['Доступно после', `${num(s.me.balance - d.amount)} PSH`]],
      note: 'Операция подписывается ключом этого устройства. Повтор той же операции не создаст второго списания.',
      run: () => PSH.wallet.send('transfer', [d.to.address, d.amount, operation]),
      success: () => `<h3>Перевод отправлен</h3><p><b class="num">−${num(d.amount)} PSH</b> · ${esc(d.to.name)}</p>`,
    });
    if (res) {
      PSH.uiState.send = { step: 1, to: null, amount: 5, manual: '' };
      await PSH.refresh();
      location.hash = '#/activity';
    }
  };

  /* ================= ПОЛУЧЕНИЕ ================= */

  PSH.screens.receive = {
    title: 'Получить PSH',
    nav: 'wallet',
    theme: 'wallet',
    auth: true,
    render() {
      const s = snap();
      const addr = s.me.address;
      return `<div class="page page-enter">
        <div class="container" style="max-width:560px">
          ${PSH.comp.breadcrumb('#/wallet', 'Кошелёк')}
          <h1>Получить PSH</h1>
          <p class="muted mt-2">Покажите QR отправителю или передайте адрес кошелька.</p>
          <div class="qr-box mt-6">
            <canvas class="qr-canvas" id="qr-receive" width="264" height="264" role="img" aria-label="QR-код адреса кошелька ${esc(addr)}"></canvas>
            <div class="code-line">${icon('wallet', 'icon--sm')} <span class="grow addr">${esc(addr)}</span></div>
            <div class="row gap-3 wrap" style="justify-content:center">
              <button class="btn btn--primary btn--sm" data-action="copy-address">${icon('copy', 'icon--sm')} Скопировать адрес</button>
              ${navigator.share ? `<button class="btn btn--ghost btn--sm" data-action="share-address">${icon('external', 'icon--sm')} Поделиться</button>` : ''}
            </div>
          </div>
          <div class="card card--glass mt-6">
            <h3>${icon('users')} Проверить поступление</h3>
            <p class="muted small mt-2">Поделитесь адресом с другим участником. Его перевод появится в истории.</p>
            <a class="btn btn--soft btn--sm mt-3" href="#/activity">Открыть историю</a>
          </div>
          <p class="muted small mt-4">${icon('shield', 'icon--sm')} Кошелёк принимает переводы только от участников закрытой сети ИРИТ–РТФ.</p>
        </div>
      </div>`;
    },
    mount(root) {
      drawQR(root.querySelector('#qr-receive'), snap().me.address);
    },
  };

  PSH.actions['copy-address'] = function () {
    copy(snap().me.address, 'Адрес скопирован');
  };
  PSH.actions['share-address'] = function () {
    navigator.share({ title: 'Мой адрес в сети «Пшик»', text: snap().me.address }).catch(() => {});
  };
  PSH.actions['peer-pay'] = async function (el) {
    el.setAttribute('aria-disabled', 'true');
    try {
      const r = await PSH.node.call('operator', 'peerTransfer', { peer: 0, to: snap().me.address, amount: 15 });
      await PSH.refresh();
      toast(`Кристина перевела 15 PSH · блок ${r.block}`, 'ok');
    } catch (e) {
      toast(e.message, 'err');
    } finally {
      el.removeAttribute('aria-disabled');
    }
  };

  /* ================= ОПЛАТА ПО КОДУ ================= */

  PSH.screens.scan = {
    title: 'Оплата по коду',
    nav: 'wallet',
    theme: 'wallet',
    auth: true,
    render() {
      const camera = 'BarcodeDetector' in window && navigator.mediaDevices;
      return `<div class="page page-enter">
        <div class="container" style="max-width:560px">
          ${PSH.comp.breadcrumb('#/wallet', 'Кошелёк')}
          <h1>Оплатить по коду</h1>
          <p class="muted mt-2">Отсканируйте код заказа или адрес кошелька.</p>
          <div class="card card--glass mt-6 center scan-box">
            <video id="scan-video" playsinline muted hidden></video>
            <div class="scan-frame" id="scan-frame"><img src="assets/mascot/st-wave.webp" alt="" width="90" height="90"></div>
            ${camera ? `<button class="btn btn--soft btn--sm mt-4" data-action="scan-camera">${icon('scan', 'icon--sm')} Включить камеру</button>`
              : '<p class="muted small mt-3">Камера в этом браузере недоступна — введите код вручную.</p>'}
          </div>
          <div class="card card--glass mt-4">
            <h3>Код вручную</h3>
            <form class="row gap-3 mt-3 wrap" data-form="scan">
              <input class="input grow" id="scan-code" placeholder="PSH-1-AB3F" aria-label="Код заказа или адрес" autocomplete="off">
              <button class="btn btn--primary btn--sm" type="submit">Найти</button>
            </form>
          </div>
        </div>
      </div>`;
    },
    mount(root) {
      root.querySelector('[data-form="scan"]').addEventListener('submit', (e) => {
        e.preventDefault();
        handleCode(root.querySelector('#scan-code').value);
      });
    },
    unmount() {
      stopCamera();
    },
  };

  function handleCode(raw) {
    const code = String(raw || '').trim().toUpperCase();
    const s = snap();
    if (!code) return toast('Введите код', 'err');
    const order = s.orders.find((o) => o.code.toUpperCase() === code);
    if (order) {
      location.hash = '#/orders/' + order.id;
      return;
    }
    if (ethers.isAddress(raw.trim())) {
      PSH.uiState.send = { step: 2, to: { address: ethers.getAddress(raw.trim()), name: M.peerName(raw.trim()), group: '' }, amount: 5, manual: '' };
      location.hash = '#/wallet/send';
      return;
    }
    toast('Код не найден среди заказов и касс', 'err');
  }

  let stream = null;
  let scanning = false;
  function stopCamera() {
    scanning = false;
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
  }

  PSH.actions['scan-fill'] = function (el) {
    const input = document.getElementById('scan-code');
    if (input) input.value = el.dataset.code;
  };

  PSH.actions['scan-camera'] = async function () {
    const video = document.getElementById('scan-video');
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      video.srcObject = stream;
      video.hidden = false;
      document.getElementById('scan-frame').hidden = true;
      await video.play();
      const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      scanning = true;
      const loop = async () => {
        if (!scanning) return;
        try {
          const found = await detector.detect(video);
          if (found.length) {
            stopCamera();
            handleCode(found[0].rawValue);
            return;
          }
        } catch (e) { /* кадр не готов */ }
        requestAnimationFrame(loop);
      };
      loop();
    } catch (e) {
      stopCamera();
      toast('Камера недоступна: ' + e.message, 'err');
    }
  };

  /* ================= ИСТОРИЯ ================= */

  PSH.uiState.activity = { period: 'all', kind: 'all', status: 'all' };

  PSH.screens.activity = {
    title: 'История операций',
    nav: 'wallet',
    theme: 'wallet',
    auth: true,
    render() {
      const s = snap();
      const f = PSH.uiState.activity;
      const months = [...new Set(s.history.map((t) => fmt.ym(t.time)))];
      const all = s.history.map((e) => ({ e, d: M.describe(e) }));
      const list = all.filter(({ e, d }) => {
        if (f.period !== 'all' && fmt.ym(e.time) !== f.period) return false;
        if (f.kind !== 'all' && d.type !== f.kind) return false;
        if (f.status === 'wait' && d.status !== 'wait') return false;
        if (f.status === 'ok' && d.status === 'wait') return false;
        return true;
      });
      const groups = [];
      list.forEach(({ e }) => {
        const day = fmt.day(e.time);
        const g = groups.find((x) => x.day === day);
        if (g) g.items.push(e);
        else groups.push({ day, items: [e] });
      });
      const chipGroup = (key, items, label) => `<div class="chips" role="group" aria-label="${label}">
        ${items.map(([v, l]) => `<button class="chip ${f[key] === v ? 'chip--active' : ''}" data-action="activity-filter" data-key="${key}" data-v="${v}" aria-pressed="${f[key] === v}">${esc(l)}</button>`).join('')}</div>`;
      const months2 = [['all', 'Все месяцы']].concat(months.map((m) => [m, fmt.monthName(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1, 15) / 1000)]));
      return `<div class="page page-enter">
        <div class="container" style="max-width:760px">
          ${PSH.comp.breadcrumb('#/wallet', 'Кошелёк')}
          <div class="page-head"><div>
            <h1>История операций</h1>
            <p class="page-head__sub muted">Каждая строка — событие контракта с номером блока. Нажмите — откроется квитанция.</p>
          </div></div>
          ${chipGroup('period', months2, 'Период')}
          ${chipGroup('kind', [['all', 'Все типы'], ['reward', 'Начисления'], ['purchase', 'Покупки'], ['transfer', 'Переводы'], ['refund', 'Возвраты'], ['grant', 'Казна']], 'Тип')}
          ${chipGroup('status', [['all', 'Любой статус'], ['ok', 'Подтверждено'], ['wait', 'В резерве']], 'Статус')}
          ${groups.length ? groups.map((g) => `<h3 class="mt-6 mb-2">${esc(g.day)}</h3>
            <div class="card card--glass"><div class="list">${g.items.map((t) => PSH.comp.txRow(t)).join('')}</div></div>`).join('')
            : `<div class="empty"><img src="assets/mascot/st-faint.webp" alt=""><h3>Операций по фильтрам нет</h3>
              <p>Попробуйте другой период или тип операции.</p><button class="btn btn--soft" data-action="activity-reset">Сбросить фильтры</button></div>`}
        </div>
      </div>`;
    },
  };

  PSH.actions['activity-filter'] = function (el) {
    PSH.uiState.activity[el.dataset.key] = el.dataset.v;
    PSH.render();
  };
  PSH.actions['activity-reset'] = function () {
    PSH.uiState.activity = { period: 'all', kind: 'all', status: 'all' };
    PSH.render();
  };

  /* ================= КВИТАНЦИЯ ================= */

  PSH.screens.receipt = {
    title: 'Квитанция',
    nav: 'wallet',
    theme: 'wallet',
    auth: true,
    render(params) {
      const s = snap();
      const e = s.history.find((x) => x.id === params.id);
      if (!e) {
        return `<div class="page"><div class="container" style="max-width:560px">
          ${PSH.comp.breadcrumb('#/activity', 'История')}
          <div class="empty"><img src="assets/mascot/st-faint.webp" alt=""><h3>Операция не найдена</h3>
          <p>Квитанции хранятся в локальной сети.</p><a class="btn btn--soft" href="#/activity">К истории</a></div></div></div>`;
      }
      const d = M.describe(e);
      const inTx = d.dir === 'in';
      let extra = '';
      if (e.kind === 'reward') {
        const reward = s.rewards.find((r) => r.tx === e.tx);
        const p = M.programs()[e.ref];
        const rep = p && p.my && p.my.report;
        const rate = rep ? p.rate[rep.role] : 0;
        const rows = rep ? p.sessions.map((ss, i) => {
          const sec = (rep.perSession || [])[i] || 0;
          const iv = rep.intervals.filter(([a, b]) => a < ss.end && b > ss.start).map(([a, b]) => `${fmt.time(Math.max(a, ss.start))}–${fmt.time(Math.min(b, ss.end))}`).join(', ');
          return `<tr><td>${esc(fmt.dayMonth(ss.start))}</td><td class="num">${esc(iv || '—')}</td><td class="right num">${Math.floor(sec / 60)}</td></tr>`;
        }).join('') : '';
        extra = `
          <div class="kv mt-4">
            <div class="kv-row"><dt>Событие</dt><dd>${esc(p ? p.title : '')}</dd></div>
            ${rep ? `<div class="kv-row"><dt>Правило</dt><dd>${esc(PSH.seed.roles[rep.role].name)} · ${rate} PSH за час · LeafEconomy v2</dd></div>` : ''}
            <div class="kv-row"><dt>Подтвердил</dt><dd>${esc(PSH.seed.organizerName)} · ${esc(fmt.dateTime(e.time))}</dd></div>
            ${reward ? `<div class="kv-row"><dt>Доказательство табеля</dt><dd><code class="hash">${esc(fmt.hash(reward.evidence))}</code></dd></div>` : ''}
          </div>
          ${rep ? `<h3 class="mt-6 mb-2">Подтверждённые интервалы</h3>
          <div class="table-wrap"><table class="table">
            <thead><tr><th>День</th><th>Время</th><th class="right">Минуты</th></tr></thead>
            <tbody>${rows}<tr><td><b>Итого</b></td><td>${fmt.duration(reward ? reward.seconds : rep.seconds)}</td><td class="right num"><b>${Math.floor((reward ? reward.seconds : rep.seconds) / 60)}</b></td></tr></tbody>
          </table></div>
          <div class="calc-box mt-4">
            <div class="calc-row"><span>Расчёт</span><b class="num">${Math.floor((reward ? reward.seconds : rep.seconds) / 60)} мин × ${rate} PSH/ч ÷ 60</b></div>
            <div class="calc-total"><span>Начислено</span><span class="psh-big num">${d.sum} PSH</span></div>
            <p class="muted small">Округление — один раз в конце программы. Перерывы и время вне расписания не оплачиваются.</p>
          </div>` : ''}`;
      } else if (e.kind === 'transfer') {
        extra = `<div class="kv mt-4"><div class="kv-row"><dt>${inTx ? 'Отправитель' : 'Получатель'}</dt><dd>${esc(e.counterpartyName)}</dd></div>
          <div class="kv-row"><dt>Адрес</dt><dd><code class="hash">${esc(fmt.short(e.counterparty))}</code></dd></div></div>`;
      } else if (d.shopOrder) {
        extra = `<div class="kv mt-4"><div class="kv-row"><dt>Заказ</dt>
          <dd><a href="#/orders/${encodeURIComponent(d.shopOrder)}">Открыть заказ</a></dd></div></div>`;
      } else if (d.order != null) {
        const o = s.orders.find((x) => x.id === d.order);
        extra = o ? `<div class="kv mt-4"><div class="kv-row"><dt>Заказ</dt><dd><a href="#/orders/${o.id}">№${o.id + 1} · ${esc(M.orderTitle(o))}</a></dd></div>
          <div class="kv-row"><dt>Статус заказа</dt><dd>${esc(M.ORDER_STAGE[o.stage])}</dd></div></div>` : '';
      }
      return `<div class="page page-enter">
        <div class="container" style="max-width:640px">
          ${PSH.comp.breadcrumb('#/activity', 'История')}
          <div class="card">
            <div class="row-2">
              <div>
                <div class="muted small">${inTx ? 'Поступление' : 'Списание'}</div>
                <div class="chart-price sum--${d.dir}">${inTx ? '+' : '−'}${num(d.sum)} PSH</div>
              </div>
              ${d.status === 'wait' ? badge('wait', 'К выдаче') : badge('ok', 'Подтверждено')}
            </div>
            <h3 class="mt-4">${esc(d.title)}</h3>
            <p class="muted small">${esc(d.meta)}</p>
            ${extra}
            <div class="kv mt-6">
              <div class="kv-row"><dt>Дата</dt><dd>${esc(fmt.dateTime(e.time))} · Екатеринбург</dd></div>
              <div class="kv-row"><dt>Блок</dt><dd class="num">${num(e.block)}</dd></div>
              <div class="kv-row"><dt>Хеш операции</dt><dd><button class="linklike hash" data-action="copy-text" data-text="${esc(e.tx)}" title="Скопировать">${esc(fmt.hash(e.tx))}</button></dd></div>
              <div class="kv-row"><dt>Контракт</dt><dd><code class="hash">${esc(fmt.short(s.contract))}</code> · сеть ${s.chainId}</dd></div>
            </div>
            <div class="row gap-3 wrap mt-6">
              ${e.kind === 'reward' ? '<button class="btn btn--soft btn--sm" data-action="ask-time">' + icon('clock', 'icon--sm') + ' Уточнить время</button>' : ''}
              <a class="btn btn--ghost btn--sm" href="#/support?ref=${encodeURIComponent(e.tx)}">Обращение в поддержку</a>
            </div>
          </div>
        </div>
      </div>`;
    },
  };

  PSH.actions['copy-text'] = function (el) {
    copy(el.dataset.text, 'Скопировано');
  };

  PSH.actions['ask-time'] = function () {
    const ref = (location.hash.split('/')[2] || '').split('?')[0];
    location.hash = '#/support?topic=reward&ref=' + ref;
  };
})();
