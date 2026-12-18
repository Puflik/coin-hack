/* История контрактных заказов, оформленных до перехода на корзину. */
(function () {
  const { icon, esc, num, rubFromKop, fmt, badge, sheet, drawQR, signFlow } = PSH.ui;
  const M = PSH.model;
  const snap = () => PSH.store.snap;
  const nowTs = () => Math.max(Math.floor(Date.now() / 1000), snap().time);

  const ORDER_BADGE = (o) => (o.stage === 1 ? badge('wait', 'К выдаче') : o.stage === 2 ? badge('ok', 'Выдан') : badge('neutral', 'Возвращён'));

  PSH.comp.chainOrderCard = (order, product = order.product || {}) => {
    const pickup = order.stage === 1 && product.place ? `Товар ждёт вас по адресу «${esc(product.place)}»` : esc(product.place || '');
    return `<a class="order-card" href="#/orders/${order.id}">
      <div class="order-card__top">
        <div class="row gap-3">
          ${product.img ? `<img class="order-card__thumb" src="${esc(product.img)}" alt="">` : ''}
          <div><b>${esc(M.orderTitle(order))}</b>
            <div class="muted small">Заказ №${order.id + 1} · ${order.created ? esc(fmt.dateTime(order.created)) : ''}</div>
            <div class="small"><b class="num">${num(order.amount)} PSH${order.rubKop ? ' + ' + rubFromKop(order.rubKop) : ''}</b></div>
          </div>
        </div>${ORDER_BADGE(order)}
      </div>
      <p class="muted small">${pickup}</p>
    </a>`;
  };

  PSH.screens.order = {
    title: 'Заказ',
    nav: 'catalog',
    auth: true,
    render(params) {
      const s = snap();
      const o = s.orders.find((x) => String(x.id) === String(params.id));
      if (!o) return PSH.comp.notFound('Заказ не найден', '#/orders', 'К заказам');
      const p = o.product || {};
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
              <div class="kv-row"><dt>Чек</dt><dd class="num">${rubFromKop(p.check)} · скидка ${o.amount} ₽</dd></div>` : ''}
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
            <div class="row gap-3 wrap mt-6">
              ${o.stage === 1 && expired ? `<button class="btn btn--danger btn--sm" data-action="order-cancel" data-id="${o.id}">Отменить заказ</button>` : ''}
              <a class="btn btn--ghost btn--sm" href="#/support?topic=order&ref=${encodeURIComponent('Заказ №' + (o.id + 1))}">Сообщить о проблеме</a>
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

  PSH.actions['order-cancel'] = async function (el) {
    const o = snap().orders.find((x) => String(x.id) === el.dataset.id);
    if (!o || o.stage !== 1 || nowTs() < o.expiry) return;
    const res = await signFlow({
      title: 'Вернуть PSH по заказу',
      rows: [['Заказ', `№${o.id + 1} · ${esc(M.orderTitle(o))}`], ['Вернётся', `${o.amount} PSH`]],
      note: 'Срок выдачи истёк — покупатель может вернуть резерв сам, без участия партнёра.',
      danger: true,
      run: () => PSH.wallet.send('resolve', [o.id, false]),
      success: () => `<h3>Возврат проведён</h3><p>+${o.amount} PSH</p>`,
    });
    if (res) await PSH.refresh();
  };
})();
