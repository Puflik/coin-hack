/* Каталог PostgreSQL, корзина и публикуемые из кабинета события. */
(function () {
  const { esc, num, toast, signFlow } = PSH.ui;
  const categories = { canteen: 'Столовая', shops: 'Магазины', services: 'Клубы и услуги' };
  const states = { paying: 'Проверяем оплату', paid: 'К выдаче', failed: 'Оплата отклонена' };
  const errors = {
    insufficient_stock: 'Товара больше нет в нужном количестве',
    catalog_changed: 'Цена или остаток изменились. Оформите заказ заново.',
    cart_empty: 'Корзина пуста',
    quote_expired: 'Предложение истекло. Оформите заказ заново.',
    student_session_required: 'Для покупки войдите в студенческий аккаунт',
  };
  const date = (value) => new Date(value).toLocaleString('ru-RU');
  const formatMoney = (value) => num(Number(value)) + ' PSH';
  const photo = (url) => url ? `<img src="${esc(url)}" alt="" loading="lazy" style="width:100%;max-height:14rem;object-fit:cover;border-radius:.5rem">` : '';
  const shopLinks = '<a class="btn btn--soft" href="#/catalog">Каталог</a><a class="btn btn--soft" href="#/catalog/cart">Корзина</a><a class="btn btn--soft" href="#/orders">Мои заказы</a>';
  let quote;
  let signed;
  let submitting = false;
  let selectedCategory = '';
  let orderFilter = 'all';

  async function api(path, method = 'GET', body) {
    const response = await fetch('/api/v1' + path, {
      method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok) throw Object.assign(new Error(errors[result.code] || result.message || result.code), {
      status: response.status, code: result.code,
    });
    return result;
  }

  const heading = (title, links = shopLinks) => `<div class="page-head"><div><h1>${esc(title)}</h1></div>
    ${links ? `<div class="row gap-2 wrap">${links}</div>` : ''}</div>`;
  const page = (title, links) => `<div class="page page-enter"><div class="container">${heading(title, links)}
    <div data-managed-content aria-live="polite">Загрузка…</div></div></div>`;
  const setError = (target, error) => {
    target.innerHTML = `<p class="card">${esc(error.message || 'Ошибка запроса')}${error.status === 401
      ? ' <a href="#/login">Войти</a>' : ''}</p>`;
  };
  function load(root, read, render) {
    const target = root.querySelector('[data-managed-content]');
    read().then((data) => { if (target.isConnected) target.innerHTML = render(data); })
      .catch((error) => { if (target.isConnected) setError(target, error); });
    return target;
  }
  const link = (href, label) => `<a class="btn btn--soft btn--sm" href="${href}">${label}</a>`;
  const productCard = (product) => PSH.comp.productCard({
    href: '#/catalog/product/' + product.id,
    title: product.title, img: product.photo_url, price: product.price_psh,
    inStock: product.stock > 0, stockLabel: `В наличии ${product.stock}`,
  });
  const eventCard = (event) => `<article class="card">
    ${photo(event.photo_url)}<h3><a href="#/managed-events/${esc(event.id)}">${esc(event.title)}</a></h3>
    <p>${date(event.starts_at)} · ${esc(event.location)}</p>
    ${event.chain_program_id == null ? '' : '<p class="small">С наградой PSH</p>'}
    <button class="btn btn--soft btn--sm" data-action="toggle-bookmark" data-key="${esc(event.id)}">
      ${PSH.model.bookmarks().includes(event.id) ? 'В закладках' : 'Сохранить'}</button></article>`;

  PSH.screens.home.mount = (root) => {
    const mountCards = async (selector, path, render, empty) => {
      const target = root.querySelector(selector);
      try {
        const cards = render(await api(path));
        if (target.isConnected) target.innerHTML = cards || `<p class="muted">${empty}</p>`;
      } catch (error) {
        if (target.isConnected) setError(target, error);
      }
    };
    void mountCards('[data-home-events]', '/events', (events) => events
      .filter((event) => Date.parse(event.ends_at) > Date.now())
      .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at))
      .slice(0, 3).map(eventCard).join(''), 'Предстоящих событий пока нет.');
    void mountCards('[data-home-products]', '/products', (products) => products
      .filter((product) => product.stock > 0).slice(0, 4).map(productCard).join(''), 'Товаров пока нет.');
  };

  const orderItems = (items) => `<div class="kv">${items.map((item) => `<div class="kv-row">
    <dt>${esc(item.title)} × ${item.quantity}<br><small>${esc(item.pickup_location)}${item.pickup_details ? ' · ' + esc(item.pickup_details) : ''}</small></dt>
    <dd>${formatMoney(item.unit_price_psh * item.quantity)}</dd></div>`).join('')}</div>`;
  let qrTimer;
  PSH.screens.studentQr = {
    title: 'Мой QR-код', nav: 'profile', auth: true,
    render: () => `<div class="page page-enter"><div class="container" style="max-width:30rem">
      ${heading('Мой QR-код', '<a class="btn btn--soft" href="#/profile">Профиль</a>')}
      <article class="card" style="text-align:center">
        <p>Покажите код организатору на мероприятии или при получении заказа.</p>
        <canvas width="520" height="520" style="width:100%;max-width:22rem;height:auto" aria-label="QR-код студента"></canvas>
        <p class="muted small" data-timer>Загрузка…</p>
        <button class="btn btn--soft mt-4" data-refresh>Обновить код</button>
      </article></div></div>`,
    mount(root) {
      clearTimeout(qrTimer);
      const canvas = root.querySelector('canvas');
      const label = root.querySelector('[data-timer]');
      const refresh = root.querySelector('[data-refresh]');
      async function generate() {
        clearTimeout(qrTimer);
        refresh.disabled = true;
        canvas.hidden = true;
        label.textContent = 'Обновляем код…';
        try {
          const started = Date.now();
          const { token } = await api('/student/qr', 'POST');
          if (!canvas.isConnected) return;
          PSH.ui.drawQR(canvas, token);
          canvas.hidden = false;
          function tick() {
            if (!canvas.isConnected) return;
            const left = Math.ceil((started + 59000 - Date.now()) / 1000);
            if (left <= 0) return generate();
            label.textContent = 'Обновится через ' + left + ' с';
            qrTimer = setTimeout(tick, 1000);
          }
          tick();
        } catch (error) {
          label.textContent = error.status === 401 ? 'Войдите в аккаунт студента' : error.message;
        } finally {
          refresh.disabled = false;
        }
      }
      refresh.onclick = generate;
      generate();
    },
    unmount() { clearTimeout(qrTimer); },
  };

  const qrLink = '<a class="btn btn--primary" href="#/qr">Мой QR-код</a>';
  const pickupNotice = (order) => {
    if (order.picked_up_at) return '<p>Получен ' + date(order.picked_up_at) + '</p>';
    if (order.status !== 'paid') return '';
    const addresses = [...new Set(order.items.map((item) => item.pickup_location))];
    return addresses.map((address) => {
      const items = order.items.filter((item) => item.pickup_location === address);
      const names = items.map((item) => esc(item.title)).join(', ');
      const multiple = items.reduce((count, item) => count + item.quantity, 0) > 1;
      return `<p class="small">${addresses.length > 1 ? `<b>${names}</b><br>` : ''}
        ${multiple ? 'Товары ждут вас по адресу' : 'Товар ждёт вас по адресу'} «${esc(address)}»</p>`;
    }).join('');
  };
  const shopOrderCard = (order) => `<a class="order-card" href="#/orders/${order.id}">
    <div class="order-card__top"><div><b>${esc(order.items.map((item) => item.title).join(', '))}</b>
      <div class="muted small">${date(order.created_at)}</div>
      <div class="small"><b class="num">${formatMoney(order.total_psh)}</b></div></div>
      ${order.picked_up_at ? PSH.ui.badge('ok', 'Выдан') : PSH.ui.badge(order.status === 'failed' ? 'err' : 'wait', states[order.status])}</div>
    ${pickupNotice(order)}</a>`;

  PSH.screens.shop = {
    title: 'Каталог', nav: 'catalog',
    render: () => page('Каталог кампуса', '<a class="btn btn--soft" href="#/catalog/cart">Корзина</a><a class="btn btn--soft" href="#/orders">Мои заказы</a>'),
    mount(root) {
      load(root, () => api('/products'), (products) => {
        const filters = Object.entries({ '': 'Все', ...categories }).map(([id, label]) => `<button class="chip
          ${selectedCategory === id ? 'chip--active' : ''}" aria-pressed="${selectedCategory === id}" data-action="shop-category" data-category="${id}">${label}</button>`).join('');
        const cards = products.filter((p) => !selectedCategory || p.category === selectedCategory).map(productCard);
        return `<div class="chips mb-3" role="group" aria-label="Категории">${filters}</div>
          ${cards.length ? `<div class="product-grid">${cards.join('')}</div>` : '<p class="card">Товаров в этой категории пока нет.</p>'}`;
      });
    },
  };
  PSH.actions['shop-category'] = (button) => { selectedCategory = button.dataset.category; PSH.render(); };

  PSH.screens.shopProduct = {
    title: 'Товар', nav: 'catalog',
    render: () => page('Товар'),
    mount(root, params) {
      load(root, () => api('/products/' + encodeURIComponent(params.id)), (product) => `<article class="card">
        ${photo(product.photo_url)}<h2>${esc(product.title)}</h2><p>${esc(product.description)}</p>
        <p>${formatMoney(product.price_psh)} · В наличии ${product.stock}</p>
        <p>${esc(product.pickup_location)} · ${esc(product.pickup_details)}</p>
        <button class="btn btn--primary" data-action="shop-add" data-id="${product.id}" ${product.stock ? '' : 'disabled'}>
          В корзину</button></article>`);
    },
  };
  PSH.actions['shop-add'] = async (button) => {
    button.disabled = true;
    try {
      const cart = await api('/student/cart');
      const id = button.dataset.id;
      const quantity = (cart.items.find((item) => item.product_id === id)?.quantity ?? 0) + 1;
      await api('/student/cart/' + id, 'PUT', { quantity });
      quote = signed = undefined;
      toast('Товар в корзине', 'ok');
    } catch (error) {
      if (error.status === 401) location.hash = '#/login';
      toast(error.message, 'err');
    } finally { button.disabled = false; }
  };

  function cartView(cart) {
    const owner = PSH.wallet.address();
    if (quote && quote.wallet_address !== owner?.toLowerCase()) quote = signed = undefined;
    if (quote) return `<form class="card" data-shop-payment><h2>Подтверждение покупки</h2>
      ${orderItems(quote.items)}<p><b>К оплате ${formatMoney(quote.total_psh)}</b></p>
      ${!PSH.wallet.unlocked() && !signed ? '<label>Пароль кошелька <input class="input" type="password" name="password" required autocomplete="current-password"></label>' : ''}
      <div class="row gap-2 wrap mt-3"><button class="btn btn--primary" ${submitting ? 'disabled' : ''}>Подписать и оплатить</button>
      <button class="btn btn--soft" type="button" data-action="shop-cancel" ${submitting ? 'disabled' : ''}>Назад в корзину</button></div></form>`;
    if (!cart.items.length) return '<p class="card">Корзина пуста. <a href="#/catalog">Перейти в каталог</a></p>';
    return `<div class="list">${cart.items.map((item) => `<article class="card"><h3>${esc(item.title)}</h3>
      <p>${formatMoney(item.price_psh)} за единицу · В наличии ${item.status === 'active' ? item.stock : 0}</p>
      <div class="row gap-2 wrap"><button class="btn btn--soft btn--sm" data-action="shop-quantity"
        data-id="${item.product_id}" data-quantity="${item.quantity - 1}" aria-label="Уменьшить количество">−</button>
        <b>${item.quantity}</b><button class="btn btn--soft btn--sm" data-action="shop-quantity"
        data-id="${item.product_id}" data-quantity="${item.quantity + 1}" aria-label="Увеличить количество"
        ${item.quantity >= Math.min(99, item.stock) || item.status !== 'active' ? 'disabled' : ''}>+</button>
        <button class="btn btn--ghost btn--sm" data-action="shop-quantity" data-id="${item.product_id}" data-quantity="0">Удалить</button></div>
      </article>`).join('')}</div><p class="mt-3"><b>Итого ${formatMoney(cart.total_psh)}</b></p>
      <button class="btn btn--primary" data-action="shop-checkout">Оформить заказ</button>`;
  }

  PSH.screens.shopCart = {
    title: 'Корзина', nav: 'catalog',
    render: () => page('Корзина'),
    mount(root) {
      const target = load(root, () => api('/student/cart'), cartView);
      target.onsubmit = async (event) => {
        const form = event.target.closest('[data-shop-payment]');
        if (!form) return;
        event.preventDefault();
        if (submitting || !quote) return;
        submitting = true;
        const blocked = [...form.querySelectorAll('button')];
        blocked.forEach((button) => { button.disabled = true; });
        const activeQuote = quote;
        try {
          if (!signed) {
            if (!PSH.wallet.unlocked()) await PSH.wallet.unlock(form.elements.password.value);
            signed = await PSH.wallet.signCall('transfer', activeQuote.transfer_args);
          }
          const order = await api('/student/orders/' + activeQuote.id + '/payment', 'POST', { raw_transaction: signed });
          quote = signed = undefined;
          location.hash = '#/orders/' + order.id;
          if (order.status === 'paid') PSH.refresh(true).catch(() => {});
        } catch (error) {
          if (error.status && error.status < 500) signed = undefined;
          toast(error.message, 'err');
        } finally {
          submitting = false;
          blocked.forEach((button) => { button.disabled = false; });
        }
      };
    },
  };
  PSH.actions['shop-quantity'] = async (button) => {
    button.disabled = true;
    const quantity = Number(button.dataset.quantity);
    try {
      await api('/student/cart/' + button.dataset.id, quantity ? 'PUT' : 'DELETE', quantity ? { quantity } : undefined);
      quote = signed = undefined;
      PSH.render();
    } catch (error) { toast(error.message, 'err'); }
    finally { button.disabled = false; }
  };
  PSH.actions['shop-checkout'] = async (button) => {
    button.disabled = true;
    try {
      quote = await api('/student/cart/checkout', 'POST', { checkout_id: crypto.randomUUID() });
      signed = undefined;
      PSH.render();
    } catch (error) { toast(error.message, 'err'); }
    finally { button.disabled = false; }
  };
  PSH.actions['shop-cancel'] = () => { if (!submitting) { quote = signed = undefined; PSH.render(); } };

  PSH.screens.shopOrders = {
    title: 'Мои заказы', nav: 'catalog', auth: true,
    render: () => page('Мои заказы'),
    mount(root) {
      load(root, () => api('/student/orders'), (orders) => {
        const chainStatuses = { 1: 'paid', 2: 'issued', 3: 'refunded' };
        const entries = [
          ...orders.map((order) => ({ status: order.picked_up_at ? 'issued' : order.status, time: Date.parse(order.created_at), card: () => shopOrderCard(order) })),
          ...PSH.store.snap.orders.map((order) => ({
            status: chainStatuses[order.stage], time: order.created * 1000,
            card: () => PSH.comp.chainOrderCard(order),
          })),
        ];
        const visible = entries.filter((entry) => orderFilter === 'all' || entry.status === orderFilter).sort((a, b) => b.time - a.time);
        const filters = [['all', 'Все'], ['paid', 'К выдаче'], ['issued', 'Выдан'], ['refunded', 'Возвращён']];
        const chips = filters.map(([id, name]) => `<button class="chip ${orderFilter === id ? 'chip--active' : ''}"
          aria-pressed="${orderFilter === id}" data-action="shop-order-filter" data-filter="${id}">${name}</button>`).join('');
        return `<div class="chips" role="group" aria-label="Статусы">${chips}</div>
          ${visible.length ? `<div class="col gap-4 mt-4">${visible.map((entry) => entry.card()).join('')}</div>`
            : '<p class="card">Заказов в этом списке пока нет. <a href="#/catalog">Перейти в каталог</a></p>'}`;
      });
    },
  };
  PSH.actions['shop-order-filter'] = (button) => { orderFilter = button.dataset.filter; PSH.render(); };
  PSH.screens.shopOrder = {
    title: 'Заказ', nav: 'catalog', auth: true,
    render: () => page('Заказ'),
    mount(root, params) {
      load(root, () => api('/student/orders/' + encodeURIComponent(params.id)), (order) => {
        const payment = PSH.store.snap.history.find((entry) => entry.tx === order.payment_tx_hash && entry.delta < 0);
        return `<article class="card">
        <h2>${order.picked_up_at ? 'Выдан' : states[order.status] || 'Ожидает подписи'}</h2><p>Номер ${esc(order.id)}</p>
        ${pickupNotice(order)}
        ${order.status === 'paid' && !order.picked_up_at ? qrLink : ''}
        ${orderItems(order.items)}<p><b>Итого ${formatMoney(order.total_psh)}</b></p>
        ${order.payment_tx_hash ? `<p class="small break">Транзакция ${esc(order.payment_tx_hash)}</p>` : ''}
        ${order.payment_receipt ? `<p class="small">Блок ${num(order.payment_receipt.block)}</p>` : ''}
        ${payment ? link('#/activity/' + encodeURIComponent(payment.id), 'Открыть квитанцию') : ''}
        ${order.status === 'paying' ? '<button class="btn btn--soft" data-action="shop-refresh">Проверить статус</button>' : ''}</article>`;
      });
    },
  };
  PSH.actions['shop-refresh'] = () => PSH.refresh().catch(() => PSH.render());

  PSH.loadManagedEvents = async (target, filter) => {
    try {
      if (filter === 'mine' && !PSH.model.joined()) {
        target.innerHTML = link('#/login', 'Войдите для просмотра записей');
        return;
      }
      const source = await api(filter === 'mine' ? '/student/events/enrollments' : '/events');
      const now = Date.now();
      const saved = new Set(PSH.model.bookmarks());
      const events = source.filter((event) => {
        if (filter === 'saved') return saved.has(event.id);
        if (filter === 'rewarded') return event.chain_program_id != null;
        if (filter === 'week') return Date.parse(event.starts_at) < now + 7 * 86400 * 1000 && Date.parse(event.ends_at) > now;
        return true;
      });
      if (target.isConnected && events.length) target.innerHTML = `<div class="masonry mt-4 mb-4">${events.map(eventCard).join('')}</div>`;
      if (target.isConnected && !events.length) target.innerHTML = '<p class="card">По этому фильтру событий нет.</p>';
    } catch (error) { if (target.isConnected) setError(target, error); }
  };

  const reportInputs = new Map();
  const reportStatuses = { pending: 'На проверке', paid: 'Начислено', rejected: 'Отклонён', review: 'Требуется ручная проверка' };
  const inputTime = (seconds) => {
    const stamp = new Date(seconds * 1000);
    return new Date(stamp.getTime() - stamp.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  };
  function attendanceForm(event, role) {
    const report = event.enrollment.report;
    const state = report ? `<p><b>${reportStatuses[report.status] || esc(report.status)}</b> ·
      ${Math.floor(report.seconds / 60)} мин · ${formatMoney(report.amount ?? report.expected)}</p>
      ${report.reason ? `<p>${esc(report.reason)}</p>` : ''}` : '';
    if (!role.rate_psh || !event.program_budget?.open || event.enrollment.paid || event.chain_pending) return state;
    if (Date.parse(event.starts_at) > Date.now()) return `${state}<p>Табель станет доступен после начала мероприятия.</p>`;
    const draft = reportInputs.get(event.id);
    return `${state}<form data-event-report class="mt-4"><h3>Табель участия</h3>
      ${event.sessions.filter((session) => session.start * 1000 < Date.now()).map((session) => {
        const old = report?.intervals?.find(([start]) => start >= session.start && start < session.end);
        const start = `start-${session.index}`;
        const end = `end-${session.index}`;
        return `<fieldset class="mt-3"><legend>${date(session.start * 1000)} — ${date(session.end * 1000)}</legend>
          <label class="field">Начало<input class="input" type="datetime-local" name="${start}" value="${esc(draft?.[start] ?? (old && inputTime(old[0])) ?? '')}"></label>
          <label class="field">Окончание<input class="input" type="datetime-local" name="${end}" value="${esc(draft?.[end] ?? (old && inputTime(old[1])) ?? '')}"></label>
        </fieldset>`;
      }).join('')}
      <button class="btn btn--primary mt-3" type="submit">${report ? 'Обновить подписанный табель' : 'Подписать и отправить'}</button>
    </form>`;
  }

  function managedEventCard(event, authenticated) {
    const chosen = event.roles.find((role) => role.position === event.enrollment?.role);
    const available = event.roles.filter((role) => role.available > 0);
    const choices = available.map((role) => `<option value="${role.position}">${esc(role.name)} · ${formatMoney(role.rate_psh)}/ч</option>`).join('');
    let action = '';
    if (chosen) {
      action = `<p><b>Вы записаны</b> · ${esc(chosen.name)}</p>
        ${event.enrollment.checked_in_at ? '<p>Присутствие отмечено · ' + date(event.enrollment.checked_in_at) + '</p>' : qrLink}
        ${!event.enrollment.checked_in_at && event.enrollment_open && !event.enrollment.paid && !['pending', 'review'].includes(event.enrollment.report?.status)
          ? '<button class="btn btn--soft" type="button" data-event-withdraw>Отменить запись</button>' : ''}
        ${attendanceForm(event, chosen)}`;
    } else if (event.enrollment_open && available.length) {
      action = authenticated ? `<form data-event-enroll><label class="field">Роль<select class="input" name="role">${choices}</select></label>
        <button type="submit" class="btn btn--primary mt-2">Записаться</button></form>`
        : '<a class="btn btn--primary" href="#/login">Войти для записи</a>';
    } else {
      action = event.enrollment_open ? '<p>Свободных мест нет.</p>' : '<p>Запись закрыта.</p>';
    }
    return `<article class="card">${photo(event.photo_url)}<h2>${esc(event.title)}</h2><p>${esc(event.description)}</p>
      <p>${esc(event.location)} · ${esc(event.organizer)}</p><p>${date(event.starts_at)} — ${date(event.ends_at)}</p>
      <p>${esc(event.rules)}</p>${event.roles.length ? `<ul>${event.roles.map((role) => `<li>${esc(role.name)} ·
        свободно ${role.available} из ${role.seats} · ${formatMoney(role.rate_psh)}/ч</li>`).join('')}</ul>` : ''}
      ${event.program_budget ? `<p class="small">Резерв программы · ${formatMoney(event.program_budget.remaining)} из ${formatMoney(event.program_budget.reserved)}</p>` : ''}
      ${action}</article>`;
  }

  PSH.screens.managedEvent = {
    title: 'Мероприятие', nav: 'events',
    render: () => page('Мероприятие', link('#/events', 'К событиям')),
    mount(root, params) {
      const id = encodeURIComponent(params.id);
      const path = '/student/events/' + id;
      let event;
      const target = load(root, async () => {
        try { return { event: await api(path), authenticated: true }; }
        catch (error) {
          if (error.status !== 401) throw error;
          return { event: await api('/events/' + id), authenticated: false };
        }
      }, (data) => {
        event = data.event;
        return managedEventCard(event, data.authenticated);
      });
      async function changeEnrollment(role) {
        const withdraw = role === null;
        const apply = (body) => api(path + (withdraw ? '/enrollment/withdraw' : '/enrollment'), withdraw ? 'POST' : 'PUT',
          withdraw ? body : { ...body, role });
        if (event.chain_program_id == null) {
          await apply({});
          toast(withdraw ? 'Запись отменена' : 'Вы записаны', 'ok');
          await PSH.refresh();
          return;
        }
        const title = withdraw ? 'Отменить запись' : 'Записаться на мероприятие';
        const name = event.roles.find((entry) => entry.position === (role ?? event.enrollment.role))?.name;
        const result = await signFlow({
          title, rows: [['Мероприятие', esc(event.title)], ['Роль', esc(name)]], confirm: 'Подписать',
          run: async () => {
            const args = withdraw ? [event.chain_program_id] : [event.chain_program_id, role];
            return apply({ raw_transaction: await PSH.wallet.signCall(withdraw ? 'withdraw' : 'enroll', args) });
          },
          success: () => `<h3>${withdraw ? 'Запись отменена' : 'Вы записаны'}</h3>`,
        });
        if (result) await PSH.refresh();
      }
      target.onclick = (click) => {
        if (click.target.closest('[data-event-withdraw]')) changeEnrollment(null).catch((error) => toast(error.message, 'err'));
      };
      target.oninput = (input) => {
        const form = input.target.closest('[data-event-report]');
        if (form) reportInputs.set(event.id, Object.fromEntries(new FormData(form)));
      };
      target.onsubmit = async (submission) => {
        submission.preventDefault();
        const form = submission.target;
        const button = form.querySelector('button[type="submit"]');
        if (!event || !button) return;
        button.disabled = true;
        try {
          if (form.matches('[data-event-enroll]')) return await changeEnrollment(Number(form.elements.role.value));
          const intervals = [];
          for (const session of event.sessions) {
            const start = form.elements.namedItem(`start-${session.index}`)?.value;
            const end = form.elements.namedItem(`end-${session.index}`)?.value;
            if (!start && !end) continue;
            if (!start || !end || Date.parse(end) <= Date.parse(start)) throw new Error('Проверьте начало и окончание каждого интервала');
            intervals.push([Date.parse(start) / 1000, Date.parse(end) / 1000]);
          }
          if (!intervals.length) throw new Error('Укажите хотя бы один интервал участия');
          const result = await signFlow({
            title: 'Подписать табель', rows: [['Мероприятие', esc(event.title)], ['Интервалы', intervals.length]],
            note: 'Табель отправится администратору на проверку.', confirm: 'Подписать',
            run: async () => {
              const { message } = await api(path + '/report-message', 'POST', { intervals });
              return api(path + '/reports', 'POST', { intervals, message, signature: await PSH.wallet.signMessage(message) });
            },
            success: (report) => `<h3>Табель отправлен</h3><p>Ожидаемое начисление · ${formatMoney(report.expected)}</p>`,
          });
          if (result) {
            reportInputs.delete(event.id);
            await PSH.refresh();
          }
        } catch (error) { toast(error.message, 'err'); }
        finally { button.disabled = false; }
      };
    },
  };
})();
