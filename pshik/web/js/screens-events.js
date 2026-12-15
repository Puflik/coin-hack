/* ==========================================================================
   «Пшик» · экраны: афиша и карточка события с записью, табелем и выплатой.
   Запись и бюджет программы — в контракте; табель подписывается ключом
   студента, организатор подтверждает его и проводит выплату.
   ========================================================================== */
window.PSH = window.PSH || {};
PSH.screens = PSH.screens || {};
PSH.actions = PSH.actions || {};
PSH.uiState = PSH.uiState || {};

(function () {
  const { icon, esc, num, fmt, badge, toast, signFlow, confirmSheet } = PSH.ui;
  const M = PSH.model;
  const A = PSH.attendance;
  const snap = () => PSH.store.snap;

  PSH.uiState.events = { filter: 'all' };
  PSH.uiState.role = {};
  PSH.uiState.sheet = {};

  /* ================= АФИША ================= */

  PSH.screens.events = {
    title: 'События',
    nav: 'events',
    render() {
      const s = snap();
      const f = PSH.uiState.events.filter;
      const bm = M.bookmarks();
      const list = M.events().filter((e) => {
        if (f === 'rewarded') return e.rewarded;
        if (f === 'mine') return e.my && e.my.role;
        if (f === 'week') return e.first - s.time < 7 * 86400 && e.last > s.time;
        if (f === 'saved') return bm.includes(e.key);
        return true;
      });
      const chip = (val, label) => `<button class="chip ${f === val ? 'chip--active' : ''}" data-action="events-filter" data-val="${val}" aria-pressed="${f === val}">${label}</button>`;
      return `<div class="page page-enter">
        <div class="container">
          <div class="page-head"><div>
            <h1>События</h1>
            <p class="page-head__sub muted">Участвуй, отмечай время — и получай листики после подтверждения организатором. Бюджет каждой программы зарезервирован в контракте заранее.</p>
          </div></div>
          <div class="chips" role="group" aria-label="Фильтры афиши">
            ${chip('all', 'Все')}${chip('rewarded', 'С наградой')}${chip('week', 'Ближайшие 7 дней')}${chip('mine', 'Мои записи')}${chip('saved', 'Закладки')}
          </div>
          ${['all', 'rewarded', 'week', 'mine'].includes(f) ? '<div data-managed-events></div>' : ''}
          ${list.length ? `<div class="masonry">${list.map((e) => PSH.comp.eventCard(e)).join('')}</div>`
            : `<div class="empty" data-legacy-events-empty><img src="assets/mascot/st-faint.webp" alt=""><h3>По фильтру ничего нет</h3>
              <p>${f === 'mine' ? 'Вы пока никуда не записаны.' : f === 'saved' ? 'Сохраните событие закладкой на обложке.' : 'Событий с такими условиями пока нет.'}</p>
              <button class="btn btn--soft" data-action="events-filter" data-val="all">Показать все события</button></div>`}
          <div class="card card--cream mt-6 row gap-4 wrap">
            <img src="assets/mascot/st-coins.webp" alt="" style="width:72px">
            <div class="grow">
              <h3>Как считаются листики</h3>
              <p class="muted small">6 PSH за час участия, 10 — волонтёру, 14 — ведущему. Минимум 30 минут за программу, до 6 часов в день, округление один раз в конце.</p>
            </div>
            <a class="btn btn--soft btn--sm" href="#/events/school">Пример расчёта</a>
          </div>
        </div>
      </div>`;
    },
    mount(root) {
      const target = root.querySelector('[data-managed-events]');
      if (target) PSH.loadManagedEvents(target, PSH.uiState.events.filter);
    },
  };

  PSH.actions['events-filter'] = function (el) {
    PSH.uiState.events.filter = el.dataset.val;
    PSH.render();
  };

  PSH.actions['toggle-bookmark'] = function (el, e) {
    if (e) e.preventDefault();
    const on = M.toggleBookmark(el.dataset.key);
    toast(on ? 'Сохранено в закладки' : 'Убрано из закладок', on ? 'ok' : undefined);
    PSH.render();
  };

  /* ================= СОБЫТИЕ ================= */

  function defaultsFor(p) {
    return p.sessions.map((ss) => ({ on: true, from: fmt.time(ss.start), to: fmt.time(ss.end) }));
  }

  function sheetState(p) {
    const st = PSH.uiState.sheet;
    if (!st[p.key]) {
      const rep = p.my && p.my.report;
      if (rep) {
        st[p.key] = p.sessions.map((ss) => {
          const iv = rep.intervals.find(([a, b]) => a < ss.end && b > ss.start);
          return iv ? { on: true, from: fmt.time(Math.max(iv[0], ss.start)), to: fmt.time(Math.min(iv[1], ss.end)) } : { on: false, from: fmt.time(ss.start), to: fmt.time(ss.end) };
        });
      } else {
        st[p.key] = defaultsFor(p);
        // Пример из концепции: 90 минут в первый день и 120 во второй.
        if (p.key === 'school' && st[p.key].length === 2) {
          st[p.key][0].to = fmt.time(p.sessions[0].start + 90 * 60);
          st[p.key][1].to = fmt.time(p.sessions[1].start + 120 * 60);
        }
      }
    }
    return st[p.key];
  }

  function intervalsFrom(p, rows) {
    const out = [];
    rows.forEach((r, i) => {
      if (!r.on) return;
      const ss = p.sessions[i];
      const a = ss.day + A.clock(r.from);
      const b = ss.day + A.clock(r.to);
      if (b <= a) throw new Error(`День ${i + 1}: время выхода должно быть позже входа`);
      out.push([a, b]);
    });
    if (!out.length) throw new Error('Отметьте хотя бы один день участия');
    return out;
  }

  function calc(p, role) {
    const rows = sheetState(p);
    try {
      const intervals = intervalsFrom(p, rows);
      const norm = A.normalize(intervals, p.sessions);
      return { ok: true, intervals, norm, amount: A.payout(norm.total, p.rate[role]) };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  }

  function calcHtml(p, role) {
    const c = calc(p, role);
    if (!c.ok) return `<div class="field__error">${icon('alert', 'icon--sm')} ${esc(c.error)}</div>`;
    const rate = p.rate[role];
    return `<div class="calc-box">
      ${p.sessions.map((ss, i) => `<div class="calc-row"><span>${esc(fmt.dayMonth(ss.start))} · ${esc(ss.title || 'сессия')}</span><b class="num">${Math.floor(c.norm.perSession[i] / 60)} мин</b></div>`).join('')}
      <div class="calc-row"><span>Всего ${Math.floor(c.norm.total / 60)} минут при ${rate} PSH/ч</span><b class="num">${Math.floor(c.norm.total / 60)} × ${rate} ÷ 60</b></div>
      <div class="calc-total"><span>${c.norm.total < A.MIN_SECONDS ? 'Меньше 30 минут — выплаты нет' : 'После подтверждения'}</span><span class="psh-big num">${c.amount} PSH</span></div>
      <p class="muted small">Время вне расписания и перерывы не учитываются, округление — один раз в конце программы.</p>
    </div>`;
  }

  function attendanceBlock(p) {
    const role = p.my.role;
    const rep = p.my.report;
    const rows = sheetState(p);
    const locked = rep && rep.status === 'paid';
    const status = rep ? (rep.status === 'pending' ? badge('wait', 'На проверке у организатора')
      : rep.status === 'rejected' ? badge('err', 'Не принят') : rep.status === 'review' ? badge('wait', 'Ручная сверка') : badge('ok', 'Подтверждён')) : '';
    return `
      <div class="section-head"><h2>${icon('clock')} Мой табель</h2>${status}</div>
      <div class="split">
        <div class="card">
          <p class="muted small">Отметьте фактическое время по дням. Табель подписывается ключом вашего кошелька и уходит организатору; выплату проводит контракт.
            ${p.first > snap().time ? '<br><b>Демо:</b> программа ещё впереди, но табель можно заполнить сразу, чтобы проверить начисление.' : ''}</p>
          ${rep && rep.reason ? `<div class="field__error mt-3">${icon('alert', 'icon--sm')} ${esc(rep.reason)}</div>` : ''}
          <div class="att-list mt-4">
            ${p.sessions.map((ss, i) => `
              <div class="att-row">
                <label class="att-row__day"><input type="checkbox" data-att="on" data-i="${i}" ${rows[i].on ? 'checked' : ''} ${locked ? 'disabled' : ''}>
                  <span><b>${esc(fmt.dayMonth(ss.start))}</b><span class="muted small" style="display:block">${esc(ss.title || '')} · ${fmt.time(ss.start)}–${fmt.time(ss.end)}</span></span></label>
                <div class="att-row__times">
                  <label class="visually-hidden" for="att-from-${i}">Вход, день ${i + 1}</label>
                  <input class="input num" type="time" step="60" id="att-from-${i}" data-att="from" data-i="${i}" value="${rows[i].from}" ${!rows[i].on || locked ? 'disabled' : ''}>
                  <span aria-hidden="true">—</span>
                  <label class="visually-hidden" for="att-to-${i}">Выход, день ${i + 1}</label>
                  <input class="input num" type="time" step="60" id="att-to-${i}" data-att="to" data-i="${i}" value="${rows[i].to}" ${!rows[i].on || locked ? 'disabled' : ''}>
                </div>
              </div>`).join('')}
          </div>
          ${locked ? '' : `<button class="btn btn--brand btn--block mt-4" data-action="report-submit" data-key="${p.key}">${icon('lock')} ${rep && rep.status === 'pending' ? 'Обновить табель' : 'Подписать и отправить табель'}</button>`}
          ${rep && rep.status === 'pending' ? `<div class="card card--soft-green mt-4">
              <b>Демо-роль организатора</b>
              <p class="small muted mt-2">В пилоте табель подтверждает ответственный. Здесь роль организатора исполняет узел учебной сети — можно провести выплату сразу.</p>
              <div class="row gap-3 wrap mt-3">
                <button class="btn btn--primary btn--sm" data-action="report-settle" data-key="${esc(rep.key)}">Подтвердить и выплатить</button>
                <a class="btn btn--ghost btn--sm" href="#/operator">Кабинет организатора</a>
              </div></div>` : ''}
        </div>
        <div id="att-calc">${calcHtml(p, role)}</div>
      </div>`;
  }

  PSH.screens.event = {
    title: 'Событие',
    nav: 'events',
    render(params) {
      const ev = M.eventByKey(params.id);
      if (!ev) return PSH.comp.notFound('Событие не найдено', '#/events', 'К афише');
      const s = snap();
      const bm = M.bookmarks().includes(ev.key);
      const head = (actions) => `
        <div class="detail-hero">
          <img class="detail-cover" src="${ev.cover}" alt="">
          <div class="row gap-2 wrap">
            ${ev.rewarded ? badge('green', 'С наградой') : badge('outline', 'Анонс партнёра')}
            ${ev.my && ev.my.role ? badge('ok', ev.my.paid ? 'Начислено' : 'Вы записаны') : ''}
            ${bm ? badge('wait', 'В закладках') : ''}
          </div>
          <h1>${esc(ev.title)}</h1>
          <p class="muted">${esc(ev.teaser)}</p>
          <div class="stats">
            <div class="stat"><div class="stat__label">Когда</div><div class="stat__value stat__value--text">${esc(ev.dateLabel)}</div></div>
            <div class="stat"><div class="stat__label">Где</div><div class="stat__value stat__value--text">${esc(ev.place)}</div></div>
            <div class="stat"><div class="stat__label">Места</div><div class="stat__value stat__value--text">${esc(ev.seatsLabel)}</div></div>
            ${ev.rewardLabel ? `<div class="stat"><div class="stat__label">Награда</div><div class="stat__value stat__value--text">${esc(ev.rewardLabel)}</div></div>` : ''}
          </div>
          ${actions}
        </div>`;

      if (ev.kind === 'announcement') {
        return `<div class="page page-enter"><div class="container">
          ${PSH.comp.breadcrumb('#/events', 'Афиша')}
          ${head(`<div class="row gap-3 wrap"><button class="btn btn--ghost" data-action="toggle-bookmark" data-key="${ev.key}">${icon('bookmark')} ${bm ? 'В закладках' : 'Сохранить'}</button></div>`)}
          <div class="card card--cream mt-6">
            <h3>Внешний анонс</h3>
            <p class="muted small mt-2">Мероприятие проводит ${esc(ev.organizer)}. Учёт времени и начисление PSH для него не предусмотрены — регистрация у организатора.</p>
          </div>
        </div></div>`;
      }

      const p = ev;
      const chain = p.chain;
      const my = p.my;
      const joined = M.joined();
      const selected = PSH.uiState.role[p.key] || (p.roles[0] && p.roles[0].role);
      const role = my && my.role ? my.role : selected;
      const enrolled = my && my.role;
      const rep = my && my.report;
      const roleInfo = p.roles.find((r) => r.role === role);

      let actions;
      if (!joined) {
        actions = `<div class="row gap-3 wrap"><a class="btn btn--brand" href="#/join?next=${encodeURIComponent('#/events/' + p.key)}">Открыть кошелёк и записаться</a>
          <button class="btn btn--ghost" data-action="toggle-bookmark" data-key="${p.key}">${icon('bookmark')} ${bm ? 'В закладках' : 'Сохранить'}</button></div>`;
      } else if (enrolled) {
        actions = `<div class="row gap-3 wrap">
          <span class="btn btn--soft" aria-disabled="true">${icon('check')} Вы записаны · ${esc(PSH.seed.roles[my.role].name)} · ${p.rate[my.role]} PSH/ч</span>
          ${!my.paid && !(rep && rep.status === 'pending') && chain.open ? `<button class="btn btn--ghost" data-action="event-withdraw" data-key="${p.key}">Отменить запись</button>` : ''}
        </div>`;
      } else if (!chain || !chain.open) {
        actions = '<p class="muted">Запись на программу закрыта.</p>';
      } else {
        actions = `<div class="row gap-3 wrap">
          <button class="btn btn--brand" data-action="event-enroll" data-key="${p.key}" ${roleInfo && roleInfo.free ? '' : 'aria-disabled="true"'}>Записаться · ${esc(roleInfo ? roleInfo.name : '')}</button>
          <button class="btn btn--ghost" data-action="toggle-bookmark" data-key="${p.key}">${icon('bookmark')} ${bm ? 'В закладках' : 'Сохранить'}</button></div>`;
      }

      const roles = `
        <div class="section-head"><h2>${icon('users')} Роль и ставка</h2></div>
        <div class="role-picker" role="radiogroup" aria-label="Роль на программе">
          ${p.roles.map((r) => {
            const active = r.role === role;
            const disabled = enrolled || !r.free;
            return `<button class="role-option ${active ? 'role-option--active' : ''}" role="radio" aria-checked="${active}" data-action="role-pick" data-key="${p.key}" data-role="${r.role}" ${disabled && !active ? 'aria-disabled="true"' : ''}>
              <span class="row-2"><b>${esc(r.name)}</b>${active ? badge('green', enrolled ? 'Ваша роль' : 'Выбрано') : ''}</span>
              <span class="role-option__rate num">${r.rate} PSH<span class="small muted" style="font-weight:500">/ч</span></span>
              <span class="muted small">${r.free ? `Свободно ${r.free} из ${r.total}` : 'Мест нет'} · до ${r.max} PSH</span>
              <span class="muted small">${esc(r.duties)}</span>
            </button>`;
          }).join('')}
        </div>`;

      const schedule = `
        <div class="section-head"><h2>${icon('calendar')} Расписание</h2><span class="muted small">${p.sessions.length} ${fmt.plural(p.sessions.length, 'оплачиваемая сессия', 'оплачиваемые сессии', 'оплачиваемых сессий')}</span></div>
        <div class="card">
          ${p.sessions.map((ss) => `<div class="session-row">
            <div class="session-row__day"><b>${fmt.dayNum(ss.start)}</b><span>${esc(fmt.monthShort(ss.start))}</span></div>
            <div><b>${esc(ss.title || 'Сессия')}</b><div class="muted small">${fmt.time(ss.start)}–${fmt.time(ss.end)} · ${esc(p.place)}</div></div>
            <div class="num"><b>${Math.round((ss.end - ss.start) / 60)} мин</b></div>
          </div>`).join('')}
          <p class="muted small mt-3">Оплачивается подтверждённое время внутри расписания, до ${fmt.duration(chain ? chain.dayCap : A.dayCap(p))} в день.</p>
        </div>`;

      const stepDone = (n) => {
        if (n === 1) return enrolled;
        if (n === 2) return !!rep;
        if (n === 3) return my && my.paid;
        return my && my.paid;
      };
      const now = !enrolled ? 1 : !rep ? 2 : !my.paid ? 3 : 0;
      const step = (n, title, text) => `<div class="tl-step ${now === n ? 'tl-step--now' : stepDone(n) ? 'tl-step--done' : ''}"><span class="tl-step__dot">${stepDone(n) && now !== n ? icon('check', 'icon--sm') : n}</span>
        <div><b>${title}</b><div class="muted small">${text}</div></div></div>`;

      const path = `
        <div class="section-head"><h2>${icon('sparkles')} Путь от записи до начисления</h2></div>
        <div class="timeline">
          ${step(1, 'Запись', 'Выбираете роль — фиксируются ставка и личный максимум.')}
          ${step(2, 'Посещение и табель', 'Отмечаете фактическое время и подписываете табель.')}
          ${step(3, 'Проверка организатором', 'Организатор подтверждает интервалы и проводит выплату в контракте.')}
          ${step(4, 'Начисление', my && my.paid ? 'Листики на кошельке, квитанция в истории.' : 'PSH приходят на кошелёк, квитанция появляется в истории.')}
        </div>`;

      const reward = my && my.paid && s.rewards.find((r) => r.program === p.id);
      const rewardEntry = reward && s.history.find((h) => h.tx === reward.tx);
      const paidBlock = reward ? `<div class="card card--soft-green mt-6 row gap-4 wrap">
          <img src="assets/mascot/st-sparkle.webp" alt="" style="width:64px">
          <div class="grow"><h3>Начислено +${reward.amount} PSH</h3><p class="muted small">Подтверждено ${fmt.duration(reward.seconds)} · блок ${num(reward.block)}</p></div>
          ${rewardEntry ? `<a class="btn btn--primary btn--sm" href="#/activity/${encodeURIComponent(rewardEntry.id)}">Квитанция</a>` : ''}
        </div>` : '';

      const budgetCalc = p.roles.filter((r) => r.total).map((r) => `${r.total} × ${r.max} PSH (${r.name.toLowerCase()})`).join(' + ');
      const conditions = `
        <div class="section-head"><h2>${icon('shield')} Условия</h2></div>
        <div class="card">
          <div class="kv">
            <div class="kv-row"><dt>Бюджет зарезервирован</dt><dd class="num">${chain ? num(chain.budget) : A.budget(p)} PSH</dd></div>
            <div class="kv-row"><dt>Расчёт бюджета</dt><dd class="num">${esc(budgetCalc)}</dd></div>
            <div class="kv-row"><dt>Осталось в фонде</dt><dd class="num">${chain ? num(chain.left) : '—'} PSH</dd></div>
            ${roleInfo ? `<div class="kv-row"><dt>Личный максимум</dt><dd class="num">${roleInfo.max} PSH (${esc(roleInfo.name.toLowerCase())})</dd></div>` : ''}
            <div class="kv-row"><dt>Подтверждение</dt><dd>Организатор подтверждает интервалы, выплата однократна</dd></div>
            <div class="kv-row"><dt>Отмена записи</dt><dd>До подачи табеля — место возвращается в программу</dd></div>
            <div class="kv-row"><dt>Организатор</dt><dd>${esc(p.organizer)}</dd></div>
          </div>
        </div>`;

      return `<div class="page page-enter">
        <div class="container">
          ${PSH.comp.breadcrumb('#/events', 'Афиша')}
          ${head(actions)}
          ${paidBlock}
          ${enrolled && !(my && my.paid) ? attendanceBlock(p) : ''}
          ${roles}
          ${schedule}
          ${path}
          ${!enrolled ? `<div class="section-head"><h2>${icon('leaf')} Пример расчёта</h2></div><div class="split"><div></div>${calcHtml(p, role || 1)}</div>` : ''}
          ${conditions}
        </div>
      </div>`;
    },
    mount(root, params) {
      const p = M.programs().find((x) => x.key === params.id);
      if (!p) return;
      root.querySelectorAll('[data-att]').forEach((input) => {
        const handler = () => {
          const rows = sheetState(p);
          const i = Number(input.dataset.i);
          if (input.dataset.att === 'on') {
            rows[i].on = input.checked;
            root.querySelectorAll(`[data-i="${i}"][type="time"]`).forEach((t) => { t.disabled = !input.checked; });
          } else rows[i][input.dataset.att] = input.value;
          const box = root.querySelector('#att-calc');
          const role = p.my && p.my.role ? p.my.role : (PSH.uiState.role[p.key] || 1);
          if (box) box.innerHTML = calcHtml(p, role);
        };
        input.addEventListener('input', handler);
        input.addEventListener('change', handler);
      });
    },
  };

  PSH.actions['role-pick'] = function (el) {
    if (el.getAttribute('aria-disabled') === 'true') return;
    PSH.uiState.role[el.dataset.key] = Number(el.dataset.role);
    PSH.render();
  };

  PSH.actions['event-enroll'] = async function (el) {
    const p = M.programs().find((x) => x.key === el.dataset.key);
    const role = PSH.uiState.role[p.key] || (p.roles[0] && p.roles[0].role);
    const info = p.roles.find((r) => r.role === role);
    if (!info || !info.free) return toast('Свободных мест для этой роли нет', 'err');
    const res = await signFlow({
      title: 'Записаться на программу',
      rows: [['Программа', esc(p.title)], ['Когда', esc(p.dateLabel)], ['Роль', `${esc(info.name)} · ${info.rate} PSH/ч`], ['Личный максимум', `до ${info.max} PSH`]],
      note: 'Ставка и правило фиксируются в записи. Начисление — после подтверждения организатором.',
      confirm: 'Подписать запись',
      run: () => PSH.wallet.send('enroll', [p.id, role]),
      success: () => `<h3>Вы записаны</h3><p>${esc(p.short)} · ${esc(info.name)}</p>`,
    });
    if (res) await PSH.refresh();
  };

  PSH.actions['event-withdraw'] = async function (el) {
    const p = M.programs().find((x) => x.key === el.dataset.key);
    const res = await signFlow({
      title: 'Отменить запись',
      rows: [['Программа', esc(p.title)], ['Роль', esc(PSH.seed.roles[p.my.role].name)]],
      note: 'Место вернётся в программу. Записаться снова можно, пока есть свободные места.',
      confirm: 'Подписать отмену',
      danger: true,
      run: () => PSH.wallet.send('withdraw', [p.id]),
      success: () => '<h3>Запись отменена</h3>',
    });
    if (res) {
      delete PSH.uiState.sheet[p.key];
      await PSH.refresh();
    }
  };

  PSH.actions['report-submit'] = async function (el) {
    const p = M.programs().find((x) => x.key === el.dataset.key);
    const c = calc(p, p.my.role);
    if (!c.ok) return toast(c.error, 'err');
    const address = snap().me.address;
    const res = await signFlow({
      title: 'Подписать табель',
      rows: [['Программа', esc(p.short)], ['Подтверждаемое время', `${fmt.duration(c.norm.total)} (${Math.floor(c.norm.total / 60)} мин)`], ['Ожидаемое начисление', `${c.amount} PSH`]],
      note: 'Табель подписывается ключом кошелька (без транзакции) и хранится вне цепочки. В сеть попадёт только итог и отпечаток табеля.',
      confirm: 'Подписать табель',
      run: async () => {
        const message = await PSH.node.call('reportMessage', address, p.id, c.intervals);
        const signature = await PSH.wallet.signMessage(message);
        return PSH.node.call('report', { address, program: p.id, intervals: c.intervals, message, signature });
      },
      success: (r) => `<h3>Табель отправлен</h3><p>Ожидается ${r.expected} PSH после подтверждения организатором.</p>`,
    });
    if (res) await PSH.refresh();
  };

  PSH.actions['report-settle'] = async function (el) {
    const ok = await confirmSheet({
      title: 'Подтвердить табель от имени организатора?',
      text: 'Узел учебной сети подпишет выплату ключом организатора: контракт проверит роль, лимиты и бюджет программы и начислит PSH.',
      confirm: 'Подтвердить и выплатить',
    });
    if (!ok) return;
    try {
      const r = await PSH.node.call('operator', 'settle', { key: el.dataset.key });
      await PSH.refresh();
      if (r.status === 'paid') toast(`Начислено +${r.amount} PSH · блок ${r.block}`, 'ok');
      else toast(r.reason || 'Табель не принят', 'err');
    } catch (e) {
      toast(e.message, 'err');
    }
  };
})();
