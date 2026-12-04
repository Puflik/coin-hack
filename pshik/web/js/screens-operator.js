/* ==========================================================================
   «Пшик» · кабинет демо-ролей (организатор, партнёр, совет), обозреватель
   блоков и страница «Как устроена сеть».
   В пилоте эти роли — разные люди со своими ключами; в учебной сети их
   исполняет узел в этом браузере, но каждое действие — подписанная транзакция.
   ========================================================================== */
window.PSH = window.PSH || {};
PSH.screens = PSH.screens || {};
PSH.actions = PSH.actions || {};
PSH.uiState = PSH.uiState || {};

(function () {
  const { icon, esc, num, rubFromKop, fmt, badge, toast, confirmSheet } = PSH.ui;
  const M = PSH.model;
  const snap = () => PSH.store.snap;

  PSH.uiState.opView = null;
  PSH.uiState.explorer = null;

  async function loadOperator() {
    try {
      PSH.uiState.opView = await PSH.node.call('operatorView');
      PSH.uiState.opError = null;
    } catch (e) {
      PSH.uiState.opError = e.message;
      toast(e.message, 'err');
    }
    PSH.render();
  }

  async function run(action, params, text) {
    try {
      const r = await PSH.node.call('operator', action, params || {});
      await PSH.refresh();
      PSH.uiState.opView = await PSH.node.call('operatorView');
      PSH.render();
      toast(text(r || {}), 'ok');
      return r;
    } catch (e) {
      toast(e.message, 'err');
      return null;
    }
  }

  async function runCase(action, params, text) {
    try {
      const r = await PSH.node.call('caseAdmin', action, params || {});
      await PSH.refresh();
      PSH.uiState.opView = await PSH.node.call('operatorView');
      PSH.render();
      toast(text(r || {}), 'ok');
      return r;
    } catch (e) {
      toast(e.message, 'err');
      return null;
    }
  }

  const TABS = [['organizer', 'Организатор', 'calendar'], ['partner', 'Партнёр', 'store'], ['council', 'Совет и казна', 'shield'], ['network', 'Сеть', 'cube']];
  const REPORT_BADGE = { pending: ['wait', 'На проверке'], paid: ['ok', 'Выплачено'], rejected: ['err', 'Отклонён'], review: ['wait', 'Сверка'] };

  const CASE_BADGE = { in_review: ['wait', 'У арбитра'], awaiting_approval: ['wait', 'Ждёт выплаты'], already_paid: ['ok', 'Выплата уже есть'], needs_review: ['err', 'На ручную проверку'], approved: ['ok', 'Начислено'], paying: ['wait', 'Сверка'], waiting_organizer: ['wait', 'Ожидает организатора'], resolved: ['ok', 'Решено'], rejected: ['err', 'Отклонено'] };

  function queueCard(v) {
    const cases = (v.cases || []).filter(c => c.status !== 'waiting_organizer');
    const nameOf = (a) => (v.members || []).find((m) => m.address.toLowerCase() === String(a).toLowerCase())?.name || a;
    return `<div class="card mt-4"><h3>Очередь арбитража</h3>
      ${cases.length ? cases.map((c) => {
        const b = c.status === 'in_review' && !c.evidence ? ['wait', 'Ожидает проверки'] : CASE_BADGE[c.status] || ['neutral', c.status];
        return `<div class="card mt-3"><b>${esc(String(c.id).slice(0, 8))}… · ${esc(c.topic || 'reward')}</b>
          <p class="small">${esc(nameOf(c.address))}</p>
          ${c.text ? `<p class="small muted">${esc(c.text)}</p>` : ''}
          <p class="small muted">Статус: ${badge(b[0], b[1])}${c.review ? ` · арбитр: ${esc(c.review.outcome)}` : ''}${c.amount != null ? ` · ${esc(String(c.amount))} PSH` : ''}</p>
          ${c.status === 'awaiting_approval' && c.review?.outcome === 'recommend_payment' ? `<button class="btn btn--primary btn--sm" data-action="op-case-approve" data-id="${esc(String(c.id))}">Выплатить${c.amount != null ? ' ' + esc(String(c.amount)) + ' PSH' : ''}</button>` : ''}
          ${!c.evidence && c.options?.length ? c.options.map((o) => `<button class="btn btn--soft btn--sm" data-action="op-case-confirm" data-id="${esc(c.id)}" data-key="${esc(o.key)}">Подтвердить табель · ${esc(String(o.minutes))} мин</button>`).join(' ') : ''}
        </div>`;
      }).join('') : '<p class="muted small">Обращений пока нет.</p>'}</div>`;
  }

  function organizerTab(v) {
    const progs = M.programs();
    const reports = v.reports;
    const requests = (v.appeals || []).filter(a => a.topic === 'reward' && a.status === 'waiting_organizer');
    return `<div class="card"><h3>Запросы по посещению</h3>
      ${requests.length ? requests.map(a => `<div class="card mt-3"><b>${esc(a.id)} · ${esc(PSH.seed.programs[a.program]?.title || 'Мероприятие')}</b><p class="small">${esc(a.address)}</p><p class="small">${esc(a.text)}</p><button class="btn btn--primary btn--sm" data-action="op-appeal-confirm" data-id="${esc(a.id)}">Подтвердить табель и выплатить</button> <button class="btn btn--ghost btn--sm" data-action="op-appeal-reject" data-id="${esc(a.id)}">Отклонить</button></div>`).join('') : '<p class="muted small">Запросов нет.</p>'}</div>
      ${queueCard(v)}
      <div class="card mt-4">
        <div class="row-2"><h3>Табели участников</h3><span class="muted small">${reports.filter((r) => r.status === 'pending').length} на проверке</span></div>
        ${reports.length ? `<div class="table-wrap"><table class="table mt-3"><thead><tr><th>Участник</th><th>Программа</th><th class="right">Время</th><th class="right">PSH</th><th>Статус</th><th></th></tr></thead><tbody>
          ${reports.map((r) => {
            const b = REPORT_BADGE[r.status] || ['neutral', r.status];
            return `<tr><td>${esc(r.name)}</td><td>${esc(M.program(r.program).short)} · ${esc(PSH.seed.roles[r.role].name.toLowerCase())}</td>
              <td class="right num">${fmt.duration(r.seconds || 0)}</td><td class="right num">${r.amount != null ? r.amount : r.expected}</td>
              <td>${badge(b[0], b[1])}${r.reason ? `<div class="muted micro">${esc(r.reason)}</div>` : ''}</td>
              <td class="right nowrap">${r.status === 'pending' ? `<button class="btn btn--primary btn--sm" data-action="op-report-confirm" data-key="${esc(r.key)}">Подтвердить</button>
                <button class="btn btn--ghost btn--sm" data-action="op-reject" data-key="${esc(r.key)}">Отклонить</button>` : r.tx ? `<a class="small" href="#/explorer?tx=${r.tx}">блок ${num(r.block)}</a>` : ''}</td></tr>`;
          }).join('')}</tbody></table></div>` : '<p class="muted small mt-3">Табелей пока нет. Запишитесь на программу и отправьте табель со страницы события.</p>'}
      </div>
      <div class="card mt-4"><h3>Программы и бюджеты</h3>
        <div class="table-wrap"><table class="table mt-3"><thead><tr><th>Программа</th><th class="right">Бюджет</th><th class="right">Остаток</th><th class="right">Свободно мест</th><th></th></tr></thead><tbody>
        ${progs.map((p) => `<tr><td><a href="#/events/${p.key}">${esc(p.short)}</a></td><td class="right num">${num(p.chain.budget)}</td><td class="right num">${num(p.chain.left)}</td>
          <td class="right num">${p.roles.map((r) => r.free).join(' / ')}</td>
          <td class="right">${p.chain.open ? `<button class="btn btn--ghost btn--sm" data-action="op-close" data-id="${p.id}">Закрыть</button>` : badge('neutral', 'Закрыта')}</td></tr>`).join('')}
        </tbody></table></div>
        <p class="muted small mt-3">Закрытие возвращает неизрасходованный остаток в казну. Записи и выплаты по закрытой программе невозможны.</p></div>`;
  }

  function partnerTab(v) {
    const items = M.items().filter(p => !p.hidden && !p.unlimited);
    const pending = v.orders.filter((o) => o.stage === 1);
    return `<div class="stats">
        <div class="stat"><div class="stat__label">Выручка партнёра</div><div class="stat__value num">${num(v.partnerBalance)}</div></div>
        <div class="stat"><div class="stat__label">Бюджет скидок</div><div class="stat__value num">${num(snap().stats.discountBudget)} ₽</div></div>
        <div class="stat"><div class="stat__label">Заказов к выдаче</div><div class="stat__value num">${pending.length}</div></div>
      </div>
      <div class="card mt-4"><h3>Заказы к выдаче</h3>
        ${pending.length ? `<div class="table-wrap"><table class="table mt-3"><thead><tr><th>№</th><th>Покупатель</th><th>Товар</th><th class="right">Оплата</th><th></th></tr></thead><tbody>
        ${pending.map((o) => `<tr><td>${o.id + 1}</td><td>${esc(o.buyerName)}</td><td>${esc(M.orderTitle(o))}</td><td class="right num">${o.amount} PSH${o.rubKop ? ' + ' + rubFromKop(o.rubKop) : ''}</td>
          <td class="right nowrap"><button class="btn btn--primary btn--sm" data-action="op-issue" data-id="${o.id}">Выдать</button> <button class="btn btn--ghost btn--sm" data-action="op-refund" data-id="${o.id}">Вернуть</button></td></tr>`).join('')}
        </tbody></table></div>` : '<p class="muted small mt-3">Нет заказов в ожидании.</p>'}</div>
      <div class="card mt-4"><h3>Остатки каталога</h3>
        <div class="table-wrap"><table class="table mt-3"><thead><tr><th>Товар</th><th class="right">Остаток</th><th></th></tr></thead><tbody>
        ${items.map((p) => `<tr><td>${esc(p.title)}</td><td class="right num">${p.stock}</td><td class="right"><button class="btn btn--ghost btn--sm" data-action="op-restock" data-id="${p.id}" data-stock="${p.stock + 10}">+10</button></td></tr>`).join('')}
        </tbody></table></div></div>`;
  }

  function councilTab(v) {
    const st = snap().stats;
    return `<div class="stats">
        <div class="stat"><div class="stat__label">Выпуск</div><div class="stat__value num">${num(st.supply)}</div></div>
        <div class="stat"><div class="stat__label">Казна</div><div class="stat__value num">${num(st.treasury)}</div></div>
        <div class="stat"><div class="stat__label">Фонды программ</div><div class="stat__value num">${num(st.fund)}</div></div>
        <div class="stat"><div class="stat__label">Эскроу</div><div class="stat__value num">${num(st.reserved)}</div></div>
        <div class="stat"><div class="stat__label">На кошельках</div><div class="stat__value num">${num(st.circulating)}</div></div>
      </div>
      <div class="card mt-4 row gap-3 wrap">${st.audit ? badge('ok', 'Инвариант сходится') : badge('err', 'Расхождение')}
        <span class="small num">${num(st.supply)} = ${num(st.treasury)} + ${num(st.fund)} + ${num(st.reserved)} + ${num(st.circulating)}</span>
        <span class="muted small">выпуск = казна + фонды + эскроу + балансы</span></div>
      <div class="card mt-4"><h3>Участники</h3>
        <div class="table-wrap"><table class="table mt-3"><thead><tr><th>Участник</th><th class="right">Доступно</th><th class="right">Резерв</th><th>Статус</th><th></th></tr></thead><tbody>
        ${v.members.map((m) => `<tr><td>${esc(m.name)}<div class="muted micro">${esc(fmt.short(m.address))}</div></td><td class="right num">${num(m.balance)}</td><td class="right num">${num(m.held)}</td>
          <td>${m.active ? badge('ok', 'Активен') : m.joined ? badge('err', 'Приостановлен') : badge('neutral', 'Не допущен')}</td>
          <td class="right nowrap">${m.joined ? `<button class="btn btn--ghost btn--sm" data-action="op-grant" data-address="${m.address}">+50 PSH</button>
            <button class="btn btn--ghost btn--sm" data-action="${m.active ? 'op-suspend' : 'op-restore'}" data-address="${m.address}">${m.active ? 'Приостановить' : 'Восстановить'}</button>` : ''}</td></tr>`).join('')}
        </tbody></table></div>
        <div class="row gap-3 wrap mt-4"><button class="btn btn--soft btn--sm" data-action="op-mint">Выпустить 1 000 PSH в казну</button></div>
        <p class="muted small mt-3">Каждое решение — предложение и два одобрения разных членов совета (3 из 4). Один член совета не может проголосовать дважды.</p></div>
      <div class="card mt-4"><h3>Решения совета</h3>
        <div class="table-wrap"><table class="table mt-3"><thead><tr><th>№</th><th>Решение</th><th>Кому</th><th class="right">Сумма</th><th>Голоса</th></tr></thead><tbody>
        ${v.proposals.map((p) => `<tr><td>${p.id + 1}</td><td>${esc(p.kindLabel)}</td><td>${esc(p.whoName)}</td><td class="right num">${p.amount || '—'}</td>
          <td>${p.executed ? badge('ok', p.votes + ' из 4 · исполнено') : badge('wait', p.votes + ' из 4')}</td></tr>`).join('')}
        </tbody></table></div></div>`;
  }

  function networkTab() {
    const s = snap();
    const roles = PSH.store.status && PSH.store.status.roles;
    const row = (label, addr) => `<div class="kv-row"><dt>${esc(label)}</dt><dd><code class="hash">${esc(fmt.short(addr))}</code></dd></div>`;
    return `<div class="card"><h3>Узел учебной сети</h3>
        <div class="kv mt-3">
          <div class="kv-row"><dt>Сеть</dt><dd>${esc(PSH.seed.networkName)} · chainId ${s.chainId}</dd></div>
          <div class="kv-row"><dt>Высота</dt><dd class="num">блок ${num(s.block)} · ${esc(fmt.dateTime(s.time))}</dd></div>
          <div class="kv-row"><dt>Контракт</dt><dd><code class="hash">${esc(s.contract)}</code></dd></div>
          <div class="kv-row"><dt>Хеш кода контракта</dt><dd><code class="hash">${esc(fmt.hash(s.codeHash))}</code></dd></div>
          ${roles ? roles.council.map((a, i) => row(PSH.seed.council[i], a)).join('') + row(PSH.seed.organizerName, roles.organizer) + row(PSH.seed.partnerName, roles.partner) + roles.peers.map((a, i) => row(PSH.seed.peers[i].name, a)).join('') : ''}
        </div>
        <p class="muted small mt-3">Ключи ролей созданы случайно при запуске сети на этом компьютере и хранятся в папке данных сервера. Для пилота роли выносятся на отдельные узлы Besu QBFT (папка network/ в репозитории).</p>
        <div class="row gap-3 wrap mt-4"><a class="btn btn--soft btn--sm" href="#/explorer">${icon('cube', 'icon--sm')} Обозреватель</a>
          </div></div>`;
  }

  PSH.screens.operator = {
    title: 'Кабинет демо-ролей',
    nav: 'profile',
    render(params) {
      const tab = TABS.some((t) => t[0] === params.id) ? params.id : 'organizer';
      const v = PSH.uiState.opView;
      const body = PSH.uiState.opError ? `<div class="card"><p class="small muted">${esc(PSH.uiState.opError)}.</p><p class="small mt-2">Кабинет доступен администратору: войдите на сайте под логином, которому выданы права командой run_pshik.py admin (или scripts/admin.mjs grant).</p></div>` : !v ? PSH.ui.skeletonList(3) : tab === 'organizer' ? organizerTab(v) : tab === 'partner' ? partnerTab(v) : tab === 'council' ? councilTab(v) : networkTab();
      return `<div class="page page-enter">
        <div class="container">
          <div class="page-head"><div><h1>Кабинет демо-ролей</h1>
            <p class="page-head__sub muted">Организатор подтверждает табели, партнёр выдаёт заказы, совет управляет казной. Действия — транзакции, подписанные ключами ролей узла.</p></div></div>
          <div class="chips" role="tablist">${TABS.map(([k, label, ic]) => `<a class="chip ${k === tab ? 'chip--active' : ''}" role="tab" aria-selected="${k === tab}" href="#/operator/${k}">${icon(ic, 'icon--sm')} ${label}</a>`).join('')}</div>
          <div class="mt-4">${body}</div>
        </div>
      </div>`;
    },
    mount(root) {
      if (!PSH.uiState.opView || PSH.uiState.opViewBlock !== (snap() && snap().block)) {
        PSH.uiState.opViewBlock = snap() && snap().block;
        loadOperator();
      }
    },
  };

  const id = (el) => Number(el.dataset.id);
  PSH.actions['op-appeal-confirm'] = (el) => run('resolveAppeal', { id: el.dataset.id, confirm: true }, (r) => r.answer);
  PSH.actions['op-appeal-reject'] = (el) => { const reason = prompt('Укажите причину отказа'); if (reason && reason.trim()) run('resolveAppeal', { id: el.dataset.id, confirm: false, reason }, (r) => r.answer); };
  PSH.actions['op-report-confirm'] = (el) => runCase('confirmReport', { key: el.dataset.key }, () => 'Табель подтверждён и отправлен арбитру');
  PSH.actions['op-case-confirm'] = (el) => runCase('confirm', { id: el.dataset.id, key: el.dataset.key }, () => 'Табель подтверждён и отправлен арбитру');
  PSH.actions['op-case-approve'] = (el) => runCase('approve', { id: el.dataset.id }, (r) => (r.status === 'approved' ? `Начислено ${r.amount} PSH` : `Статус: ${r.status}`));
  PSH.actions['op-reject'] = (el) => run('reject', { key: el.dataset.key, reason: 'Время не подтверждено ответственным' }, () => 'Табель отклонён');
  PSH.actions['op-close'] = async (el) => {
    if (await confirmSheet({ title: 'Закрыть программу?', text: 'Остаток бюджета вернётся в казну, новые записи и выплаты станут невозможны.', confirm: 'Закрыть', danger: true })) run('closeProgram', { id: id(el) }, (r) => `Программа закрыта · блок ${r.block}`);
  };
  PSH.actions['op-issue'] = (el) => run('issue', { id: id(el) }, (r) => `Заказ выдан · блок ${r.block}`);
  PSH.actions['op-refund'] = (el) => run('refund', { id: id(el) }, (r) => `Возврат проведён · блок ${r.block}`);
  PSH.actions['op-restock'] = (el) => run('restock', { id: id(el), stock: Number(el.dataset.stock) }, (r) => `Остаток обновлён · блок ${r.block}`);
  PSH.actions['op-mint'] = (el) => run('mint', { amount: 1000 }, () => 'Совет выпустил 1 000 PSH в казну');
  PSH.actions['op-grant'] = (el) => run('grant', { address: el.dataset.address, amount: 50 }, () => 'Казна перевела 50 PSH');
  PSH.actions['op-suspend'] = (el) => run('suspend', { address: el.dataset.address }, () => 'Участие приостановлено');
  PSH.actions['op-restore'] = (el) => run('restore', { address: el.dataset.address }, () => 'Участие восстановлено');


  /* ================= ОБОЗРЕВАТЕЛЬ ================= */

  async function loadExplorer(before, append) {
    try {
      const data = await PSH.node.call('explorer', { before, limit: 15 });
      const prev = PSH.uiState.explorer;
      PSH.uiState.explorer = append && prev ? Object.assign(data, { blocks: prev.blocks.concat(data.blocks) }) : data;
      PSH.uiState.explorerBlock = snap().block;
    } catch (e) {
      toast(e.message, 'err');
    }
    if (location.hash.startsWith('#/explorer')) PSH.render();
  }

  PSH.screens.explorer = {
    title: 'Обозреватель блоков',
    nav: 'profile',
    render(params) {
      const s = snap();
      const q = params.query || {};
      const ex = PSH.uiState.explorer;
      const focusBlock = q.block ? Number(q.block) : null;
      const blocks = ex ? ex.blocks : [];
      const last = blocks.length ? blocks[blocks.length - 1].number : 0;
      return `<div class="page page-enter">
        <div class="container">
          <div class="page-head"><div><h1>Обозреватель блоков</h1>
            <p class="page-head__sub muted">Общая цепочка локального сервера: каждый блок содержит подписанные транзакции и квитанции событий контракта.</p></div>
            <button class="btn btn--ghost btn--sm" data-action="explorer-refresh">${icon('refresh', 'icon--sm')} Обновить</button></div>
          <div class="stats">
            <div class="stat"><div class="stat__label">Высота</div><div class="stat__value num">${num(s.block)}</div></div>
            <div class="stat"><div class="stat__label">Сеть</div><div class="stat__value num">${s.chainId}</div></div>
            <div class="stat"><div class="stat__label">Выпуск</div><div class="stat__value num">${num(s.stats.supply)}</div></div>
            <div class="stat"><div class="stat__label">Инвариант</div><div class="stat__value">${s.stats.audit ? badge('ok', 'сходится') : badge('err', 'нет')}</div></div>
          </div>
          <p class="muted small mt-3">Контракт <code class="hash">${esc(s.contract)}</code></p>
          ${!ex ? PSH.ui.skeletonList(4) : `<div class="col gap-3 mt-4">${blocks.map((b) => `<div class="card block-card ${focusBlock === b.number ? 'block-card--focus' : ''}" id="block-${b.number}">
            <div class="row-2 wrap gap-2"><div><b class="num">Блок ${num(b.number)}</b> <span class="muted small">· ${esc(fmt.dateTime(b.time))}</span></div>
              <code class="hash muted small">${esc(fmt.hash(b.hash))}</code></div>
            ${b.txs.length ? b.txs.map((t) => `<div class="block-tx ${q.tx === t.hash ? 'block-tx--focus' : ''}">
              <span>${t.status ? badge('ok', 'успех') : badge('err', 'отказ')}</span>
              <span class="grow"><b>${esc(t.method)}</b>${t.args ? `<span class="muted small">(${esc(t.args)})</span>` : ''}
                <span class="muted micro" style="display:block">${esc(t.fromName)} · nonce ${t.nonce} · событий ${t.logs} · газ ${num(t.gasUsed)}</span></span>
              <button class="linklike hash small" data-action="copy-text" data-text="${esc(t.hash)}" title="Скопировать хеш">${esc(fmt.hash(t.hash))}</button></div>`).join('')
              : '<p class="muted small mt-2">Пустой блок — такт сети после простоя.</p>'}
          </div>`).join('')}</div>
          ${last > 0 ? `<button class="btn btn--soft btn--block mt-4" data-action="explorer-more" data-before="${last - 1}">Показать более ранние блоки</button>` : ''}`}
        </div>
      </div>`;
    },
    mount(root, params) {
      const q = params.query || {};
      const target = q.block ? Number(q.block) : null;
      const ex = PSH.uiState.explorer;
      const stale = !ex || PSH.uiState.explorerBlock !== snap().block;
      const missing = target != null && ex && !ex.blocks.some((b) => b.number === target);
      if (stale || missing) loadExplorer(target != null ? target + 2 : undefined);
      else if (target != null) {
        const el = root.querySelector('#block-' + target);
        if (el) el.scrollIntoView({ block: 'center' });
      }
    },
  };

  PSH.actions['explorer-refresh'] = () => loadExplorer();
  PSH.actions['explorer-more'] = (el) => loadExplorer(Number(el.dataset.before), true);

  /* ================= КАК УСТРОЕНА СЕТЬ ================= */

  PSH.screens.about = {
    title: 'Как устроена сеть',
    nav: 'home',
    render() {
      const repo = document.querySelector('meta[name="pshik-repo"]');
      const repoUrl = repo && repo.content && repo.content.startsWith('https://') ? repo.content : '';
      const s = snap();
      return `<div class="page page-enter">
        <div class="container" style="max-width:820px">
          <div class="page-head"><div><h1>Как устроена сеть</h1>
            <p class="page-head__sub muted">«Пшик» — закрытая экономика кампуса: листики выпускает совет, начисляют организаторы по правилам, принимают партнёры.</p></div></div>
          <div class="steps">
            <div class="step-card"><span class="step-card__num">1</span><h3>Совет 3 из 4</h3><p class="muted small">Выпуск в казну, допуск адресов, выплаты и приостановка — только решением трёх разных членов совета.</p></div>
            <div class="step-card"><span class="step-card__num">2</span><h3>Контракт LeafEconomy</h3><p class="muted small">Балансы, бюджеты программ, заказы. Инвариант: выпуск = казна + фонды + эскроу + балансы.</p></div>
            <div class="step-card"><span class="step-card__num">3</span><h3>Ключ у студента</h3><p class="muted small">Ключ создаётся и шифруется в браузере. Узел получает только подписанные операции.</p></div>
          </div>
          <div class="card mt-6"><h3>Что работает в этой демо-версии</h3>
            <div class="kv mt-3">
              <div class="kv-row"><dt>Блокчейн</dt><dd>EVM (Ganache, hardfork berlin) на локальном сервере; блоки сохраняются на диске</dd></div>
              <div class="kv-row"><dt>Контракт</dt><dd>LeafEconomy v2, Solidity 0.8.28 — тот же байткод, что проходит приёмочные тесты в CI</dd></div>
              <div class="kv-row"><dt>Роли</dt><dd>совет (4 ключа), организатор, партнёр и два студента-соседа — ключи создаются случайно при запуске сети</dd></div>
              <div class="kv-row"><dt>Часы</dt><dd>метки блоков идут по реальному времени</dd></div>
              <div class="kv-row"><dt>Данные</dt><dd>только на этом устройстве: никаких серверов, сайт — статические файлы на GitHub Pages</dd></div>
              ${s ? `<div class="kv-row"><dt>Сейчас</dt><dd class="num">блок ${num(s.block)} · ${s.history ? s.history.length : 0} ваших движений · выпуск ${num(s.stats.supply)} PSH</dd></div>` : ''}
            </div></div>
          <div class="card mt-4"><h3>Путь к пилоту</h3>
            <p class="muted small mt-2">Для пилота ИРИТ–РТФ тот же контракт разворачивается в закрытой сети Hyperledger Besu с консенсусом QBFT (4 валидатора, блок 2 с, нулевая цена газа). Скрипты — в папке <code>network/</code>, регламент — в <code>docs/</code>.</p>
            ${repoUrl ? `<a class="btn btn--soft btn--sm mt-4" href="${esc(repoUrl)}" target="_blank" rel="noopener">${icon('github', 'icon--sm')} Исходный код на GitHub</a>` : ''}
          </div>
          <div class="card card--cream mt-4"><h3>Ограничения демо</h3>
            <p class="muted small mt-2">Все аккаунты этого сервера используют одну сеть. Можно переводить PSH между зарегистрированными кошельками.</p></div>
        </div>
      </div>`;
    },
  };
})();


