/* ==========================================================================
   «Пшик» · экраны: каталог, товар (в т.ч. смешанная оплата), заказы.
   Заказы исполняет контракт; цены и остатки — из сети.
   ========================================================================== */
window.PSH = window.PSH || {};
PSH.screens = PSH.screens || {};
PSH.actions = PSH.actions || {};
PSH.uiState = PSH.uiState || {};

(function () {
  const { icon, esc, num, rubFromKop, fmt, badge, toast, sheet, drawQR, signFlow, confirmSheet } = PSH.ui;
  const M = PSH.model;
  const snap = () => PSH.store.snap;
  const op = () => ethers.hexlify(ethers.randomBytes(32));
  const nowTs = () => Math.max(Math.floor(Date.now() / 1000), snap() ? snap().time : 0);

  PSH.uiState.catalog = 'all';
  PSH.uiState.orders = 'all';
  PSH.uiState.discount = 30;


  /* ================= КАТАЛОГ ================= */

  const CATS = [['all', 'Всё'], ['0', 'Столовая'], ['1', 'Магазины'], ['2', 'Клубы и услуги']];

  PSH.screens.catalog = {
    title: 'Каталог',
    nav: 'catalog',
    render() {
      const f = PSH.uiState.catalog;
      const items = M.items().filter((p) => !p.hidden && (f === 'all' || String(p.sector) === f));
      const joined = M.joined();
      return `<div class="page page-enter">
        <div class="container">
          <div class="page-head">
            <div>
              <h1>Каталог кампуса</h1>
              <p class="page-head__sub muted">Выберите товар и оплатите заказ листиками.</p>
            </div>
            ${joined ? `<a class="btn btn--soft btn--sm" href="#/orders">${icon('box', 'icon--sm')} Мои заказы</a>` : ''}
          </div>
          <div class="chips" role="group" aria-label="Категории">
            ${CATS.map(([v, label]) => `<button class="chip ${f === v ? 'chip--active' : ''}" data-action="catalog-filter" data-v="${v}" aria-pressed="${f === v}">${label}</button>`).join('')}
          </div>
          <div class="product-grid mt-4">${items.map((p) => PSH.comp.productCard(p)).join('')}</div>

        </div>
      </div>`;
    },
  };

  PSH.actions['catalog-filter'] = function (el) {
    PSH.uiState.catalog = el.dataset.v;
    PSH.render();
  };

  /* ================= ТОВАР ================= */

  function discountLimit(p) {
    const s = snap();
    if (!s.me) return p.maxDiscount;
    return Math.max(0, Math.min(p.maxDiscount, s.me.balance, s.stats.discountBudget));
  }

  function mixedPreview(p) {
    const x = PSH.uiState.discount;
    const check = p.check / 100;
    return `<div class="reserve-preview">
      <div class="reserve-preview__row"><span>Чек</span><b class="num">${num(check)} ₽</b></div>
      <div class="reserve-preview__row"><span>Списать листиками</span><b class="num">${x} PSH = −${x} ₽</b></div>
      <div class="reserve-preview__row"><span>К оплате рублями на кассе</span><b class="num">${num(check - x)} ₽</b></div>
    </div>`;
  }

  PSH.screens.product = {
    title: 'Товар',
    nav: 'catalog',
    render(params) {
      const p = M.itemByKey(params.id);
      if (!p) return PSH.comp.notFound('Товар не найден', '#/catalog', 'В каталог');
      const s = snap();
      const joined = M.joined();
      const open = joined ? s.orders.find((o) => o.item === p.id && o.stage === 1) : null;
      if (p.mixed) PSH.uiState.discount = Math.max(1, Math.min(PSH.uiState.discount || 30, discountLimit(p) || 1));
      const price = p.mixed
        ? `<div class="price-split"><span class="num">${PSH.uiState.discount} PSH</span><span class="plus">+</span><span class="num">${num(p.check / 100 - PSH.uiState.discount)} ₽</span></div>
           <p class="muted small mt-2">Чек ${num(p.check / 100)} ₽. Листиками можно оплатить до ${p.maxDiscount} ₽ (20% чека), 1 PSH = 1 ₽ скидки.</p>`
        : `<div class="price-split"><span class="num">${num(p.price)} PSH</span></div>`;
      let action;
      if (!p.inStock) {
        action = '<button class="btn btn--block" disabled>Закончился</button><p class="muted small mt-2">Ожидается пополнение у партнёра.</p>';
      } else if (!joined) {
        action = `<a class="btn btn--brand btn--block" href="#/join?next=${encodeURIComponent('#/catalog/' + p.key)}">${icon('wallet')} Открыть кошелёк для заказа</a>`;
      } else if (open) {
        action = `<div class="card card--soft-green">
            <div class="row-2"><div><b>Заказ №${open.id + 1} оформлен</b><div class="muted small">${esc(p.place)}</div></div>${badge('wait', 'К выдаче')}</div>
            <a class="btn btn--primary btn--block mt-4" href="#/orders/${open.id}">Мой заказ</a></div>`;
      } else if (p.mixed) {
        const lim = discountLimit(p);
        action = lim < 1 ? '<p class="field__error">Недостаточно PSH или бюджета скидок партнёра.</p>' : `
          <div class="field">
            <label class="field__label" for="disc">Списать листиками, PSH</label>
            <div class="stepper">
              <button data-action="disc-step" data-d="-1" aria-label="Меньше">−</button>
              <input class="input num" id="disc" inputmode="numeric" value="${PSH.uiState.discount}" aria-describedby="disc-hint">
              <button data-action="disc-step" data-d="1" aria-label="Больше">+</button>
            </div>
            <div class="field__hint" id="disc-hint">От 1 до ${lim} PSH · доступно ${num(s.me.balance)} PSH</div>
          </div>
          <div id="disc-live">${mixedPreview(p)}</div>
          <button class="btn btn--brand btn--block mt-4" data-action="order-create" data-key="${p.key}">${icon('box')} Оформить заказ</button>
          <p class="muted small mt-2">${esc(p.returns)}</p>`;
      } else {
        action = `<button class="btn btn--brand btn--block" data-action="order-create" data-key="${p.key}" ${s.me.balance < p.price ? 'aria-disabled="true"' : ''}>${icon('box')} Оформить заказ · ${num(p.price)} PSH</button>
          ${s.me.balance < p.price ? `<p class="field__error mt-2">Доступно ${num(s.me.balance)} PSH — не хватает ${num(p.price - s.me.balance)}</p>` : ''}
          <p class="muted small mt-2">${esc(p.returns)}</p>`;
      }
      return `<div class="page page-enter">
        <div class="container">
          ${PSH.comp.breadcrumb('#/catalog', 'Каталог')}
          <div class="split split--even">
            <div><div class="card" style="padding:12px"><img src="${p.img}" alt="Иллюстрация: ${esc(p.title)}" style="width:100%;border-radius:16px"></div></div>
            <div class="col gap-4">
              <div>
                <div class="row gap-2 wrap">${badge('outline', p.sectorLabel)} ${p.inStock ? badge('green', p.stockLabel) : badge('err', 'Закончился')}</div>
                <h1 class="mt-3">${esc(p.title)}</h1>
                <div class="mt-4">${price}</div>
              </div>
              <div class="card"><div class="kv">
                <div class="kv-row"><dt>Место выдачи</dt><dd>${esc(p.place)}</dd></div>
                <div class="kv-row"><dt>Когда</dt><dd>${esc(p.schedule)}</dd></div>
                <div class="kv-row"><dt>Описание</dt><dd style="max-width:32ch">${esc(p.desc)}</dd></div>
                <div class="kv-row"><dt>Возврат</dt><dd>${esc(p.returns)}</dd></div>
              </div></div>
              ${action}
            </div>
          </div>
        </div>
      </div>`;
    },
    mount(root, params) {
      const input = root.querySelector('#disc');
      if (!input) return;
      const p = M.itemByKey(params.id);
      input.addEventListener('input', () => {
        const v = Math.max(0, parseInt(input.value.replace(/\D/g, ''), 10) || 0);
        PSH.uiState.discount = v;
        const live = root.querySelector('#disc-live');
        if (live) live.innerHTML = v >= 1 && v <= discountLimit(p) ? mixedPreview(p) : `<div class="field__error">От 1 до ${discountLimit(p)} PSH</div>`;
      });
    },
  };

  PSH.actions['disc-step'] = function (el) {
    const p = M.itemByKey((location.hash.split('/')[2] || '').split('?')[0]);
    PSH.uiState.discount = Math.max(1, Math.min(discountLimit(p), (PSH.uiState.discount || 1) + Number(el.dataset.d)));
    PSH.render();
  };

  PSH.actions['order-create'] = async function (el) {
    if (el.getAttribute('aria-disabled') === 'true') return;
    const p = M.itemByKey(el.dataset.key);
    const s = snap();
    const discount = p.mixed ? PSH.uiState.discount : 0;
    const psh = p.mixed ? discount : p.price;
    if (p.mixed && (discount < 1 || discount > discountLimit(p))) return toast(`Списание — от 1 до ${discountLimit(p)} PSH`, 'err');
    if (psh > s.me.balance) return toast(`Недостаточно PSH: доступно ${s.me.balance}`, 'err');
    const operation = op();
    const rows = [['Товар', esc(p.title)], ['Резерв PSH', `${num(psh)} PSH`]];
    if (p.mixed) rows.push(['К оплате на кассе', `${num(p.check / 100 - discount)} ₽ (тестовый чек)`]);
    rows.push(['Место выдачи', esc(p.place)], ['Доступно после', `${num(s.me.balance - psh)} PSH`]);
    let created = null;
    const res = await signFlow({
      title: 'Оформить заказ',
      rows,
      note: 'PSH уходят в резерв контракта и передаются партнёру после выдачи. При отмене возвращаются обе части оплаты.',
      run: async () => {
        const r = await PSH.wallet.send('order', [p.id, discount, operation]);
        await PSH.refresh();
        created = snap().orders.find((o) => o.item === p.id && o.stage === 1);
        return r;
      },
      success: () => `<h3>Заказ оформлен</h3><p>${esc(p.title)} · статус «К выдаче»</p>${created ? `<a class="btn btn--soft btn--sm mt-2" href="#/orders/${created.id}" data-action="close-sheet">Открыть заказ №${created.id + 1}</a>` : ''}`,
    });
    if (res) PSH.render();
  };

  /* ================= ЗАКАЗЫ ================= */

  const ORDER_BADGE = (o) => (o.stage === 1 ? badge('wait', 'К выдаче') : o.stage === 2 ? badge('ok', 'Выдан') : badge('neutral', 'Возвращён'));

  PSH.screens.orders = {
    title: 'Заказы',
    nav: 'catalog',
    auth: true,
    render() {
      const s = snap();
      const f = PSH.uiState.orders;
      const list = s.orders.filter((o) => f === 'all' || String(o.stage) === f);
      const chips = `<div class="chips" role="group" aria-label="Статусы">
        ${[['all', 'Все'], ['1', 'К выдаче'], ['2', 'Выдан'], ['3', 'Возвращён']].map(([v, l]) => `<button class="chip ${f === v ? 'chip--active' : ''}" data-action="orders-filter" data-v="${v}" aria-pressed="${f === v}">${l}</button>`).join('')}
      </div>`;
      const items = M.items();
      return `<div class="page page-enter">
        <div class="container" style="max-width:760px">
          <div class="page-head"><div>
            <h1>Мои заказы</h1>
            <p class="page-head__sub muted">Сумма, место выдачи и статус каждого заказа. Код выдачи показывается кассиру.</p>
          </div></div>
          ${chips}
          ${list.length ? `<div class="col gap-4 mt-4">${list.map((o) => {
            const p = items[o.item] || {};
            return `<a class="order-card" href="#/orders/${o.id}">
              <div class="order-card__top">
                <div class="row gap-3">
                  <img class="order-card__thumb" src="${p.img || ''}" alt="">
                  <div><b>${esc(M.orderTitle(o))}</b>
                    <div class="muted small">Заказ №${o.id + 1} · ${o.created ? esc(fmt.dateTime(o.created)) : ''}</div>
                    <div class="small"><b class="num">${num(o.amount)} PSH${o.rubKop ? ' + ' + rubFromKop(o.rubKop) : ''}</b></div></div>
                </div>${ORDER_BADGE(o)}
              </div>
              <div class="row-2 small"><span class="muted">${esc(p.place || '')}</span><span class="muted">${o.stage === 1 ? 'Выдать до ' + esc(fmt.dateTime(o.expiry)) : o.resolvedAt ? esc(fmt.dateTime(o.resolvedAt)) : ''}</span></div>
            </a>`;
          }).join('')}</div>` : `<div class="empty"><img src="assets/mascot/st-faint.webp" alt="">
            <h3>Заказов с таким статусом нет</h3><p>Загляните в каталог кампуса.</p><a class="btn btn--soft" href="#/catalog">В каталог</a></div>`}
        </div>
      </div>`;
    },
  };

  PSH.actions['orders-filter'] = function (el) {
    PSH.uiState.orders = el.dataset.v;
    PSH.render();
  };

  PSH.screens.order = {
    title: 'Заказ',
    nav: 'catalog',
    auth: true,
    render(params) {
      const s = snap();
      const o = s.orders.find((x) => String(x.id) === String(params.id));
      if (!o) return PSH.comp.notFound('Заказ не найден', '#/orders', 'К заказам');
      const p = M.items()[o.item] || {};
      const check = PSH.seed.items[o.item] ? PSH.seed.items[o.item].check : 0;
      const timeline = [
        { t: 'Заказ создан', when: o.created ? fmt.dateTime(o.created) : '', done: true },
        { t: `Резерв подтверждён сетью · ${o.amount} PSH`, when: o.createdTx ? 'хеш ' + fmt.hash(o.createdTx) : '', done: true },
      ];
      if (o.rubKop) timeline.push({ t: `Рублёвая часть на кассе · ${rubFromKop(o.rubKop)}`, when: 'тестовый чек', done: o.stage !== 1, now: false });
      if (o.stage === 1) timeline.push({ t: 'К выдаче', when: `ждём вас до ${fmt.dateTime(o.expiry)}`, now: true });
      if (o.stage === 2) timeline.push({ t: 'Выдан · PSH переданы партнёру', when: o.resolvedAt ? fmt.dateTime(o.resolvedAt) : '', done: true });
      if (o.stage === 3) timeline.push({ t: `Возврат · ${o.amount} PSH на кошелёк`, when: o.resolvedAt ? fmt.dateTime(o.resolvedAt) : '', done: true });
      const expired = nowTs() >= o.expiry;
      return `<div class="page page-enter">
        <div class="container" style="max-width:720px">
          ${PSH.comp.breadcrumb('#/orders', 'Заказы')}
          <div class="card">
            <div class="row gap-4 wrap">
              <img src="${p.img || ''}" alt="" style="width:88px;height:88px;border-radius:16px;object-fit:cover">
              <div><div class="muted small">Заказ №${o.id + 1} · ${o.created ? esc(fmt.dateTime(o.created)) : ''}</div>
                <h1 style="font-size:var(--fs-h2)">${esc(M.orderTitle(o))}</h1><div class="mt-2">${ORDER_BADGE(o)}</div></div>
            </div>
            <div class="section-head" style="margin:var(--sp-6) 0 var(--sp-3)"><h3>Сумма</h3></div>
            <div class="kv">
              <div class="kv-row"><dt>Списано PSH</dt><dd class="num">${num(o.amount)} PSH</dd></div>
              ${o.rubKop ? `<div class="kv-row"><dt>К оплате рублями</dt><dd class="num">${rubFromKop(o.rubKop)}</dd></div>
              <div class="kv-row"><dt>Чек</dt><dd class="num">${rubFromKop(check)} · скидка ${o.amount} ₽</dd></div>` : ''}
              <div class="kv-row"><dt>Место выдачи</dt><dd>${esc(p.place || '')}</dd></div>
              <div class="kv-row"><dt>Срок выдачи</dt><dd>${esc(fmt.dateTime(o.expiry))}</dd></div>
            </div>
            ${o.stage === 1 ? `<div class="qr-box mt-6">
                <canvas class="qr-canvas" id="qr-order" width="240" height="240" role="img" aria-label="QR-код выдачи заказа ${esc(o.code)}"></canvas>
                <div class="code-line">${icon('qr', 'icon--sm')} <span class="grow">${esc(o.code)}</span></div>
                <button class="btn btn--primary" data-action="order-code" data-id="${o.id}">${icon('eye')} Показать код кассиру</button>
              </div>` : ''}
            <div class="section-head" style="margin:var(--sp-6) 0 var(--sp-3)"><h3>Путь заказа</h3></div>
            <div class="timeline">${timeline.map((t) => `<div class="tl-step ${t.now ? 'tl-step--now' : t.done ? 'tl-step--done' : ''}">
              <span class="tl-step__dot">${t.done && !t.now ? icon('check', 'icon--sm') : ''}</span>
              <div><b>${esc(t.t)}</b><div class="muted small">${esc(t.when)}</div></div></div>`).join('')}</div>
            ${o.stage === 3 ? `<div class="card card--cream mt-4"><div class="row gap-3">${icon('refresh')}<b>Возврат проведён</b></div>
              <p class="muted small mt-2">PSH вернулись на кошелёк${o.rubKop ? ', рублёвая часть — на кассе' : ''}. Квитанция — в истории операций.</p></div>` : ''}
            ${o.stage === 1 ? `<div class="card card--soft-green mt-6">
                <b>Демо-роль кассира партнёра</b>
                <p class="small muted mt-2">Кассир сканирует код и подтверждает выдачу — PSH из резерва уходят партнёру. Здесь роль партнёра исполняет узел учебной сети.</p>
                <button class="btn btn--primary btn--sm mt-3" data-action="order-issue" data-id="${o.id}">Выдать заказ (как кассир)</button>
              </div>` : ''}
            <div class="row gap-3 wrap mt-6">
              ${o.stage === 1 ? `<button class="btn btn--danger btn--sm" data-action="order-cancel" data-id="${o.id}" data-expired="${expired}">Отменить заказ</button>` : ''}
              <a class="btn btn--ghost btn--sm" href="#/support?topic=order&ref=${encodeURIComponent('Заказ №' + (o.id + 1))}">Сообщить о проблеме</a>
              ${o.stage !== 1 ? `<a class="btn btn--soft btn--sm" href="#/catalog/${p.key}">Заказать снова</a>` : ''}
            </div>
          </div>
        </div>
      </div>`;
    },
    mount(root, params) {
      const o = snap().orders.find((x) => String(x.id) === String(params.id));
      if (o) drawQR(root.querySelector('#qr-order'), o.code);
    },
  };

  PSH.actions['order-code'] = function (el) {
    const o = snap().orders.find((x) => String(x.id) === el.dataset.id);
    sheet(`<h3>Код выдачи</h3>
      <p class="muted small">Покажите экран кассиру или сотруднику пункта выдачи.</p>
      <div class="qr-box mt-4"><canvas class="qr-canvas" id="qr-big" width="300" height="300" role="img" aria-label="Код ${esc(o.code)}"></canvas>
        <div class="code-line center" style="justify-content:center"><b>${esc(o.code)}</b></div></div>
      <button class="btn btn--ghost btn--block mt-4" data-action="close-sheet">Закрыть</button>`, { label: 'Код выдачи' });
    drawQR(document.querySelector('#qr-big'), o.code);
  };

  PSH.actions['order-issue'] = async function (el) {
    try {
      const r = await PSH.node.call('operator', 'issue', { id: Number(el.dataset.id) });
      await PSH.refresh();
      toast(`Заказ выдан · блок ${r.block}`, 'ok');
    } catch (e) {
      toast(e.message, 'err');
    }
  };

  PSH.actions['order-cancel'] = async function (el) {
    const o = snap().orders.find((x) => String(x.id) === el.dataset.id);
    if (el.dataset.expired === 'true') {
      const res = await signFlow({
        title: 'Вернуть PSH по заказу',
        rows: [['Заказ', `№${o.id + 1} · ${esc(M.orderTitle(o))}`], ['Вернётся', `${o.amount} PSH`]],
        note: 'Срок выдачи истёк — покупатель может вернуть резерв сам, без участия партнёра.',
        danger: true,
        run: () => PSH.wallet.send('resolve', [o.id, false]),
        success: () => `<h3>Возврат проведён</h3><p>+${o.amount} PSH</p>`,
      });
      if (res) await PSH.refresh();
      return;
    }
    const ok = await confirmSheet({
      title: 'Отменить заказ?',
      text: `До истечения срока возврат проводит партнёр. Демо-партнёр в этом браузере подтвердит отмену сразу: вернём ${o.amount} PSH${o.rubKop ? ' и ' + rubFromKop(o.rubKop) + ' на кассе' : ''}.`,
      confirm: 'Отменить и вернуть',
      danger: true,
    });
    if (!ok) return;
    try {
      const r = await PSH.node.call('operator', 'refund', { id: o.id });
      await PSH.refresh();
      toast(`Заказ отменён · ${o.amount} PSH возвращены · блок ${r.block}`, 'ok');
    } catch (e) {
      toast(e.message, 'err');
    }
  };

})();
