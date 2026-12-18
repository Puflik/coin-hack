/* ==========================================================================
   «Пшик» · экраны: открытие кошелька (допуск подписью), профиль,
   уведомления и поддержка.
   ========================================================================== */
window.PSH = window.PSH || {};
PSH.screens = PSH.screens || {};
PSH.actions = PSH.actions || {};
PSH.uiState = PSH.uiState || {};

(function () {
  const { icon, esc, num, fmt, badge, toast, sheet, closeSheet, confirmSheet, copy } = PSH.ui;
  const M = PSH.model;
  const snap = () => PSH.store.snap;

  PSH.uiState.join = { mode: null, busy: false, log: [] };

  /* ================= ОТКРЫТИЕ КОШЕЛЬКА ================= */

  function nextHash(params) {
    const n = params.query && params.query.next;
    return n && n.startsWith('#/') && !n.startsWith('#/join') ? n : '#/wallet';
  }

  function busyView(title) {
    const st = PSH.uiState.join;
    return `<div class="auth-wrap"><div class="auth-card">
      <img class="auth-card__logo" src="assets/mascot/st-juggle.webp" alt="">
      <h1 style="font-size:var(--fs-h2)">${esc(title)}</h1>
      <p class="muted small mt-2">Совет учебной сети голосует по-настоящему: каждое решение — транзакция с подписью члена совета.</p>
      <div class="join-log mt-4" aria-live="polite">${st.log.map((l) => `<div class="join-log__row">${icon('check', 'icon--sm')} ${esc(l)}</div>`).join('')}
        <div class="join-log__row join-log__row--now"><span class="spinner spinner--sm" aria-hidden="true"></span> ${esc(st.now || 'Готовим ключ…')}</div></div>
    </div></div>`;
  }

  PSH.screens.join = {
    title: 'Открыть кошелёк',
    nav: 'wallet',
    render(params) {
      const st = PSH.uiState.join;
      if (st.busy) return busyView('Открываем кошелёк');
      if (M.joined()) {
        return `<div class="auth-wrap"><div class="auth-card">
          <img class="auth-card__logo" src="assets/mascot/st-thumb.webp" alt="">
          <h1 style="font-size:var(--fs-h2)">Кошелёк уже открыт</h1>
          <p class="muted mt-2">${esc(M.name())} · ${esc(fmt.short(snap().me.address))}</p>
          <a class="btn btn--brand btn--block mt-6" href="${esc(nextHash(params))}">Продолжить</a></div></div>`;
      }
      const has = PSH.wallet.has();
      const prof = PSH.wallet.profile() || {};
      const mode = st.mode || 'new';
      const tabs = `<div class="chips" role="tablist" style="justify-content:center">
        ${has ? `<button class="chip ${mode === 'existing' ? 'chip--active' : ''}" data-action="join-mode" data-mode="existing" role="tab" aria-selected="${mode === 'existing'}">Ключ этого устройства</button>` : ''}
        <button class="chip ${mode === 'new' ? 'chip--active' : ''}" data-action="join-mode" data-mode="new" role="tab" aria-selected="${mode === 'new'}">Новый кошелёк</button>
        <button class="chip ${mode === 'restore' ? 'chip--active' : ''}" data-action="join-mode" data-mode="restore" role="tab" aria-selected="${mode === 'restore'}">Из файла</button>
      </div>`;
      const profileFields = `
        <div class="field"><label class="field__label" for="j-name">Имя и фамилия</label>
          <input class="input" id="j-name" autocomplete="name" required maxlength="60" value="${esc(prof.name || '')}" placeholder="Алина Ковалёва"></div>
        <div class="field"><label class="field__label" for="j-group">Учебная группа</label>
          <input class="input" id="j-group" maxlength="24" value="${esc(prof.group || '')}" placeholder="ИСТб-2401"></div>`;
      const loginField = '<label class="field">Логин<input class="input" id="j-login" required maxlength="48" autocomplete="username" placeholder="alina.irt"><span class="field__hint">3–48 латинских букв, цифр или знаков . _ -</span></label>';
      let form;
      if (mode === 'existing') {
        form = `<form data-form="join" data-mode="existing" novalidate>
          <p class="muted small">Ключ найден: <code class="hash">${esc(fmt.short(PSH.wallet.address()))}</code>. Учебная сеть могла обновиться — подайте заявку на допуск заново, ключ и адрес сохранятся.</p>
          ${profileFields}
          <div class="field"><label class="field__label" for="j-pass">Пароль этого устройства</label>
            <input class="input" id="j-pass" type="password" autocomplete="current-password" required minlength="8"></div>
          <div class="field__error" id="j-err" role="alert" hidden></div>
          <button class="btn btn--brand btn--block mt-4" type="submit">${icon('key')} Войти и подать заявку</button>
        </form>`;
      } else if (mode === 'restore') {
        form = `<form data-form="join" data-mode="restore" novalidate>
          <p class="muted small">Загрузите копию ключа (файл pshik-wallet-….json), сохранённую раньше в профиле.</p>
          <div class="field"><label class="field__label" for="j-file">Файл ключа</label>
            <input class="input" id="j-file" type="file" accept="application/json,.json" required></div>
          ${profileFields}
          <div class="field"><label class="field__label" for="j-pass">Пароль от файла</label>
            <input class="input" id="j-pass" type="password" autocomplete="current-password" required minlength="8"></div>
          <div class="field__error" id="j-err" role="alert" hidden></div>
          <button class="btn btn--brand btn--block mt-4" type="submit">${icon('upload')} Восстановить кошелёк</button>
        </form>`;
      } else {
        form = `<form data-form="join" data-mode="new" novalidate>
          ${loginField}${profileFields}
          <div class="field"><label class="field__label" for="j-pass">Пароль этого устройства</label>
            <input class="input" id="j-pass" type="password" autocomplete="new-password" required minlength="8">
            <div class="field__hint">Минимум 8 символов. Шифрует ключ в браузере; восстановить пароль нельзя.</div></div>
          <div class="field"><label class="field__label" for="j-pass2">Повторите пароль</label>
            <input class="input" id="j-pass2" type="password" autocomplete="new-password" required minlength="8"></div>
          <label class="row gap-2 small mt-2" style="align-items:flex-start"><input type="checkbox" id="j-ok" required style="margin-top:3px">
            <span>Понимаю, что это учебная сеть: листики не имеют денежной стоимости, а копия ключа защищена моим паролем.</span></label>
          ${has ? '<p class="field__hint mt-2">Новый кошелёк заменит ключ этого устройства. Сначала скачайте копию старого ключа в профиле.</p>' : ''}
          <div class="field__error" id="j-err" role="alert" hidden></div>
          <button class="btn btn--brand btn--block mt-4" type="submit">${icon('wallet')} Создать кошелёк и подать заявку</button>
        </form>`;
      }
      return `<div class="auth-wrap"><div class="auth-card">
        <img class="auth-card__logo" src="assets/mascot/st-wave.webp" alt="">
        <h1 style="font-size:var(--fs-h2)">Кошелёк «Пшик»</h1>
        <p class="muted small mt-2">Ключ создаётся в браузере. Сеть регистрирует кошелёк по подписи одноразового запроса.</p>
        <p class="mt-4"><a href="#/login">Уже есть аккаунт? Войти по логину</a></p><div class="mt-4">${tabs}</div>
        <div class="mt-4 left">${form}</div>
        <p class="muted micro mt-4">${icon('shield', 'icon--sm')} Сервер хранит зашифрованную копию кошелька. Пароль расшифровывает её в браузере.</p>
      </div></div>`;
    },
    mount(root, params) {
      const form = root.querySelector('[data-form="join"]');
      if (!form) return;
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        submitJoin(form, params);
      });
    },
  };

  PSH.actions['join-mode'] = function (el) {
    PSH.uiState.join.mode = el.dataset.mode;
    PSH.render();
  };

  async function submitJoin(form, params) {
    const mode = form.dataset.mode;
    const err = form.querySelector('#j-err');
    const fail = (m) => { err.hidden = false; err.textContent = m; };
    const name = form.querySelector('#j-name').value.trim();
    const group = form.querySelector('#j-group').value.trim();
    const pass = form.querySelector('#j-pass').value;
    const login = form.querySelector('#j-login')?.value.trim().toLowerCase();
    if(mode==='new' && !/^[a-z0-9_.-]{3,48}$/.test(login))return fail('Введите логин из 3–48 латинских букв, цифр или знаков . _ -');
    if (name.length < 2) return fail('Укажите имя — его увидят организатор и партнёры при выдаче.');
    if (pass.length < 8) return fail('Пароль — не короче 8 символов.');
    let json = null;
    if (mode === 'new') {
      if (pass !== form.querySelector('#j-pass2').value) return fail('Пароли не совпадают.');
      if (!form.querySelector('#j-ok').checked) return fail('Подтвердите условия учебной сети.');
    }
    if (mode === 'restore') {
      const f = form.querySelector('#j-file').files[0];
      if (!f) return fail('Выберите файл ключа.');
      json = await f.text();
    }
    const button = form.querySelector('button[type="submit"]');
    if (button.disabled) return;
    button.disabled = true;
    const label = button.textContent;
    button.textContent = 'Открываем кошелёк…';
    err.hidden = true;
    try {
      const draft = mode === 'new' ? await PSH.wallet.prepare(pass) : null;
      if (mode === 'restore') await PSH.wallet.restore(json, pass);
      if (mode === 'existing') await PSH.wallet.unlock(pass);
      const address = draft ? draft.address : PSH.wallet.address();
      const { message } = await PSH.node.call('challenge', address);
      const signature = await (draft || PSH.wallet).signMessage(message);
      const signup = draft ? { login, proof: await PSH.loginProof(login, pass), keystore: draft.keystore } : {};
      const joined = await PSH.node.call('join', { address, signature, name, group, ...signup });
      if (draft) draft.save();
      PSH.wallet.setProfile(joined.profile);
      PSH.uiState.join.mode = null;
      await PSH.refresh();
      location.hash = nextHash(params);
    } catch (error) {
      fail(error.message);
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  }

  /* ================= ПРОФИЛЬ ================= */

  PSH.screens.profile = {
    title: 'Профиль',
    nav: 'profile',
    auth: true,
    render() {
      const s = snap();
      const me = s.me;
      const p = me.profile || {};
      const menu = [
        ['#/orders', 'box', 'Мои заказы', 'адреса выдачи'],
        ['#/activity', 'doc', 'История операций', `${s.history.length} записей`],
        ['#/inbox', 'bell', 'Уведомления', M.unreadCount() ? `${M.unreadCount()} новых` : 'всё прочитано'],
        ['#/support', 'info', 'Поддержка', 'обращения и споры'],
        ['#/operator', 'users', 'Кабинет демо-ролей', 'организатор, партнёр, совет'],
        ['#/about', 'shield', 'Как устроена сеть', 'контракт, роли, данные'],
      ];
      return `<div class="page page-enter">
        <div class="container" style="max-width:760px">
          <div class="profile-head">
            <span class="avatar avatar--lg"><img src="assets/mascot/st-love.webp" alt=""></span>
            <div class="grow">
              <h1 style="font-size:var(--fs-h2)">${esc(p.name || 'Участник')}</h1>
              <p class="muted small">${esc(p.group || 'ИРИТ–РТФ')} · ${me.active ? 'участник сети' : 'участие приостановлено'}</p>
              <div class="row gap-2 wrap mt-2">${me.active ? badge('ok', 'Допущен советом') : badge('err', 'Приостановлен')} ${PSH.wallet.unlocked() ? badge('green', 'Ключ разблокирован') : badge('outline', 'Ключ заблокирован')}</div>
            </div>
          </div>
          <a class="btn btn--primary mt-4" href="#/qr">Мой QR-код</a>
          <div class="stats mt-6">
            <div class="stat"><div class="stat__label">Доступно</div><div class="stat__value num">${num(me.balance)}</div></div>
            <div class="stat"><div class="stat__label">Резерв</div><div class="stat__value num">${num(me.held)}</div></div>
            <div class="stat"><div class="stat__label">Заработано</div><div class="stat__value num">${num(me.earned)}</div></div>
          </div>
          <div class="card mt-6">
            <div class="kv">
              <div class="kv-row"><dt>Адрес кошелька</dt><dd><button class="linklike hash" data-action="copy-text" data-text="${esc(me.address)}">${esc(fmt.short(me.address))} ${icon('copy', 'icon--sm')}</button></dd></div>
              <div class="kv-row"><dt>Номер участника</dt><dd><code class="hash">${esc(fmt.hash(me.memberId))}</code></dd></div>
              <div class="kv-row"><dt>Сеть</dt><dd>${esc(PSH.seed.networkName)} · ${s.chainId}</dd></div>
            </div>
          </div>
          <div class="card mt-4" data-telegram-status aria-live="polite">Проверяем Telegram…</div>
          <div class="menu-list mt-6">${menu.map(([href, ic, t, sub]) => `<a class="menu-item" href="${href}">${icon(ic)}<span class="grow"><b>${t}</b><span class="muted small" style="display:block">${esc(sub)}</span></span><span class="menu-item__chev">${icon('chevronRight')}</span></a>`).join('')}</div>
          <h2 class="mt-8 mb-4">Ключ и данные</h2>
          <div class="card">
            <p class="muted small">Ключ защищён паролем. Можно скачать резервную копию.</p>
            <div class="row gap-3 wrap mt-4">
              <button class="btn btn--soft btn--sm" data-action="key-export">${icon('download', 'icon--sm')} Скачать копию ключа</button>
              ${PSH.wallet.unlocked() ? `<button class="btn btn--ghost btn--sm" data-action="key-lock">${icon('lock', 'icon--sm')} Заблокировать ключ</button>` : ''}
            </div>
          </div>
          <div class="card mt-4 danger-zone">
            <h3>Учебная сеть</h3>
            <p class="muted small mt-2">Войти повторно можно по логину и паролю.</p>
            <div class="row gap-3 wrap mt-4">

              <button class="btn btn--ghost btn--sm" data-action="wallet-forget">${icon('logout', 'icon--sm')} Выйти из аккаунта</button>
            </div>
          </div>
        </div>
      </div>`;
    },
    mount(root) {
      const area = root.querySelector('[data-telegram-status]');
      const endpoint = '/api/v1/student/telegram';
      fetch(endpoint, {cache:'no-store'}).then(async response => {
        if (!response.ok) throw Error();
        const state = await response.json();
        if (!area.isConnected) return;
        if (!state.linked) {
          area.innerHTML = '<a class="btn btn--soft" href="/telegram/login">Подключить Telegram</a>';
          return;
        }
        area.innerHTML = '<p>Telegram подключён · ID …' + esc(state.suffix) + '</p>' +
          '<button class="btn btn--ghost" type="button">Отвязать или сменить аккаунт</button>';
        area.querySelector('button').onclick = () => PSH.ui.signFlow({
          title:'Отвязать Telegram?', danger:true, confirm:'Подписать и отвязать',
          note:'Уведомления и доступ через бота отключатся. Для подключения другого аккаунта войдите в кошелёк заново.',
          run:async () => {
            const signature = await PSH.wallet.signMessage(state.message);
            const result = await fetch(endpoint + '/unlink',{method:'POST', headers:{'Content-Type':'application/json'},
              body:JSON.stringify({signature})});
            if (!result.ok) throw Error('Привязка изменилась. Обновите профиль и повторите.');
            return result.json();
          },
          success:() => '<h3>Telegram отключён</h3><a href="#/login">Войти в кошелёк</a>',
          after:() => { PSH.wallet.lock(); location.hash = '#/login'; location.reload(); },
        });
      }).catch(() => {
        if (area.isConnected) area.innerHTML = 'Статус Telegram недоступен. <a href="/telegram/login">Открыть подключение</a>';
      });
    },
  };

  PSH.actions['key-export'] = function () {
    try {
      PSH.wallet.exportKeystore();
      toast('Файл ключа скачан. Храните его отдельно от пароля.', 'ok');
    } catch (e) {
      toast(e.message, 'err');
    }
  };

  PSH.actions['key-lock'] = function () {
    PSH.wallet.lock();
    toast('Ключ заблокирован — для подписи понадобится пароль');
    PSH.render();
  };

  PSH.actions['network-reset'] = async function () {
    const ok = await confirmSheet({
      title: 'Сбросить учебную сеть?',
      text: 'Удалятся блоки, балансы, заказы и табели в этом браузере. Сеть развернётся заново с новым советом и казной. Ключ кошелька сохранится.',
      confirm: 'Сбросить сеть',
      danger: true,
    });
    if (!ok) return;
    await PSH.resetNetwork();
  };

  PSH.actions['wallet-forget'] = async function () {
    const ok = await confirmSheet({
      title: 'Выйти из аккаунта?',
      text: 'Для повторного входа понадобятся логин и пароль или резервная копия ключа.',
      confirm: 'Выйти',
      danger: true,
    });
    if (!ok) return;
    await PSH.node.call('logout');
    PSH.uiState.opView = null;
    PSH.uiState.opError = null;
    PSH.wallet.forget();
    await PSH.refresh();
    location.hash = '#/';
    toast('Ключ удалён с устройства');
  };

  /* ================= УВЕДОМЛЕНИЯ ================= */

  PSH.screens.inbox = {
    title: 'Уведомления',
    nav: 'profile',
    auth: true,
    render() {
      const list = M.notifications();
      const read = M.readSet();
      return `<div class="page page-enter">
        <div class="container" style="max-width:760px">
          <div class="page-head"><div><h1>Уведомления</h1>
            <p class="page-head__sub muted">Начисления, выдачи, итоги торгов и решения по табелям.</p></div>
            ${list.some((n) => !read.has(n.id)) ? '<button class="btn btn--ghost btn--sm" data-action="inbox-read-all">Прочитать все</button>' : ''}</div>
          ${list.length ? `<div class="card"><div class="list">${list.map((n) => `<a class="notif-row ${read.has(n.id) ? '' : 'notif-row--unread'}" href="${n.href}" data-action="inbox-open" data-id="${esc(n.id)}">
            <span class="tx-row__icon tx-row__icon--in">${icon(n.icon)}</span>
            <span class="grow"><b>${esc(n.title)}</b><span class="muted small" style="display:block">${esc(n.text)}</span></span>
            <span class="muted micro nowrap">${esc(fmt.dateTime(n.time))}</span></a>`).join('')}</div></div>`
            : '<div class="empty"><img src="assets/mascot/st-faint.webp" alt=""><h3>Уведомлений пока нет</h3><p>Здесь появятся начисления, выдачи и итоги торгов.</p></div>'}
        </div>
      </div>`;
    },
  };

  PSH.actions['inbox-open'] = function (el) {
    M.markRead([el.dataset.id]);
    location.hash = el.getAttribute('href');
  };

  PSH.actions['inbox-read-all'] = function () {
    M.markRead(M.notifications().map((n) => n.id));
    PSH.render();
  };

  /* ================= ПОДДЕРЖКА ================= */

  const TOPICS = { reward: 'Начисление за событие', order: 'Заказ и выдача', transfer: 'Перевод', other: 'Другое' };

  PSH.screens.support = {
    title: 'Поддержка',
    nav: 'profile',
    auth: true,
    render(params) {
      const q = params.query || {};
      const list = PSH.uiState.appeals || [];
      return `<div class="page page-enter">
        <div class="container" style="max-width:760px">
          <div class="page-head"><div><h1>Поддержка</h1>
            <p class="page-head__sub muted">Здесь можно подать обращение по начислению, заказу или переводу и посмотреть его статус.</p></div></div>
          <div class="card"><h3>Telegram</h3><p class="small muted">Бот показывает баланс, историю и принимает обращения. Войдите через Telegram, чтобы привязать аккаунт к кошельку.</p><a class="btn btn--soft mt-3" href="/telegram/login">Подключить Telegram</a></div>
          <div class="card">
            <form data-form="appeal">
              <div class="field"><label class="field__label" for="ap-topic">Тема</label>
                <select class="input" id="ap-topic">${Object.entries(TOPICS).map(([k, v]) => `<option value="${k}" ${q.topic === k ? 'selected' : ''}>${v}</option>`).join('')}</select></div>
              <div class="field"><label class="field__label" for="ap-program">Мероприятие (для спора о начислении)</label>
                <select class="input" id="ap-program"><option value="">Выберите мероприятие</option>${(snap()?.programs || []).filter((p) => p.title).map((p) => `<option value="${p.id}">${esc(p.title)}</option>`).join('')}</select></div>
              <div class="field"><label class="field__label" for="ap-ref">Операция или заказ</label>
                <input class="input" id="ap-ref" value="${esc(q.ref || '')}" placeholder="хеш операции, номер заказа"></div>
              <div class="field"><label class="field__label" for="ap-text">Что произошло</label>
                <textarea class="input" id="ap-text" rows="4" maxlength="1000" placeholder="Например: я пришёл в 10:00, а в табеле учтено с 10:30"></textarea></div>
              <button class="btn btn--primary" type="submit">${icon('send', 'icon--sm')} Отправить обращение</button>
            </form>
          </div>
          <h2 class="mt-8 mb-4">Мои обращения</h2>
          ${list.length ? `<div class="col gap-3">${list.map((a) => `<div class="card">
            <div class="row-2"><b>${esc(a.id)} · ${esc(TOPICS[a.topic] || a.topic)}</b>${badge(['resolved', 'approved', 'already_paid'].includes(a.status) ? 'ok' : a.status === 'rejected' ? 'err' : 'wait', ({resolved:'Решено', rejected:'Отклонено', waiting_organizer:'Ожидает организатора', awaiting_approval:'Ждёт выплаты', already_paid:'Уже выплачено', approved:'Начислено', needs_review:'На ручной проверке'})[a.status] || 'В работе')}</div>
            <p class="small mt-2">${esc(a.text)}</p>
            ${a.answer ? `<p class="small mt-2">${esc(a.answer)}</p>` : ''}
            ${a.review?.explanation ? `<p class="muted small mt-2">Арбитр: ${esc(a.review.model_explanation || a.review.explanation)}</p>` : ''}
            ${a.status === 'approved' && a.amount != null ? `<p class="small mt-2">Начислено ${num(a.amount)} PSH</p>` : ''}
            <p class="muted micro mt-2">${esc(fmt.dateTime(a.createdAt))}${a.ref ? ' · ' + esc(a.ref.length > 24 ? fmt.hash(a.ref) : a.ref) : ''}</p></div>`).join('')}</div>`
            : '<p class="muted">Обращений пока нет.</p>'}
          <div class="card card--cream mt-6"><h3>Частые вопросы</h3>
            <div class="kv mt-3">
              <div class="kv-row"><dt>Почему начислено меньше?</dt><dd>Учитывается только время внутри расписания и не больше 6 часов в день.</dd></div>
              <div class="kv-row"><dt>Куда делся резерв?</dt><dd>Он возвращается после выдачи заказа, отмены или закрытия раунда.</dd></div>
              <div class="kv-row"><dt>Можно ли вывести PSH?</dt><dd>Нет: листики работают только внутри закрытой сети кампуса.</dd></div>
            </div></div>
        </div>
      </div>`;
    },
    mount(root) {
      PSH.node.call('appeals', PSH.wallet.address()).then((list) => {
        const was = JSON.stringify(PSH.uiState.appeals || []);
        PSH.uiState.appeals = list;
        if (JSON.stringify(list) !== was) PSH.render();
      }).catch(() => {});
      root.querySelector('[data-form="appeal"]').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const program = root.querySelector('#ap-program').value;
          if (root.querySelector('#ap-topic').value === 'reward' && program === '') throw Error('Выберите мероприятие');
          const a = await PSH.node.call('appeal', { address: PSH.wallet.address(), topic: root.querySelector('#ap-topic').value, program: program === '' ? null : Number(program), ref: root.querySelector('#ap-ref').value, text: root.querySelector('#ap-text').value });
          PSH.uiState.appeals = [a].concat(PSH.uiState.appeals || []);
          toast(`Обращение ${a.id} принято`, 'ok');
          PSH.render();
        } catch (err) {
          toast(err.message, 'err');
        }
      });
    },
  };

  PSH.helpers = { closeSheet, sheet, copy };
})();

PSH.screens.login={
  title:'Вход',nav:'profile',
  render(){return '<div class="auth-wrap"><div class="auth-card"><h1>Вход в Пшик</h1><form id="login-form"><label class="field">Логин<input class="input" name="login" autocomplete="username" required></label><label class="field">Пароль<input class="input" name="password" type="password" autocomplete="current-password" required></label><p role="alert"></p><button class="btn btn--brand btn--block mt-4">Войти</button></form><a class="btn mt-4" href="#/join">Создать кошелёк</a></div></div>';},
  mount(root){const form=root.querySelector('form');form.onsubmit=async event=>{
    event.preventDefault();const button=form.querySelector('button');button.disabled=true;
    try{
      const login=form.elements.login.value.trim().toLowerCase(),pass=form.elements.password.value;
      const proof=await PSH.loginProof(login,pass);
      const account=await PSH.node.call('account',{login,proof});
      const address=await PSH.wallet.restore(account.keystore,pass);
      const {message}=await PSH.node.call('challenge',address);
      const joined=await PSH.node.call('join',{address,signature:await PSH.wallet.signMessage(message)});
      PSH.wallet.setProfile(joined.profile);await PSH.refresh();location.hash='#/wallet';
    }catch(error){form.querySelector('[role=alert]').textContent=error.message;}finally{button.disabled=false;}
  };}
};

