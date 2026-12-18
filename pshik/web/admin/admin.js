'use strict';

const section = document.querySelector('#section');
const navigation = document.querySelector('#sections');
const feedback = document.querySelector('#feedback');
const loginForm = document.querySelector('#login');
const activationForm = document.querySelector('#activate');
const logout = document.querySelector('#logout');
const inviteParams = new URLSearchParams(location.hash.slice(1));
const labels = {
  draft: 'Черновик', published: 'Опубликовано', closed: 'Запись закрыта', archived: 'В архиве', active: 'В каталоге',
  paying: 'Проверяется оплата', paid: 'Оплачен', failed: 'Оплата отклонена', pending: 'На проверке',
  resolved: 'Решено', rejected: 'Отклонено', review: 'На ручной проверке', awaiting_approval: 'Ждёт выплаты', approved: 'Выплачено',
  needs_review: 'На ручной проверке', in_review: 'Анализируется', already_paid: 'Уже выплачено',
};
const errors = { product_not_editable: 'Товар в архиве', event_not_editable: 'Мероприятие нельзя изменить в этом статусе' };
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const date = (value) => new Date(value).toLocaleString('ru-RU');
const status = (value) => escape(labels[value] ?? value);
let sectionVersion = 0;

async function api(url, method = 'GET', body) {
  const response = await fetch('/api/v1/admin' + url, {
    method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 204) return null;
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(errors[value.code] || value.message || value.code), { status: response.status });
  return value;
}

function message(text, error = false) {
  feedback.textContent = text;
  feedback.toggleAttribute('data-error', error);
}

async function perform(button, task) {
  if (button) button.disabled = true;
  message('');
  try { await task(); } catch (error) { message(error.message || 'Ошибка запроса', true); }
  finally { if (button) button.disabled = false; }
}

const list = (items, render) => items.length
  ? `<div class="list">${items.map(render).join('')}</div>` : '<p>Здесь пока нет записей.</p>';
const localInput = (value) => {
  const parsed = new Date(value);
  return new Date(parsed.getTime() - parsed.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

function addRole(container, role = {}, locked = false) {
  const row = document.createElement('div');
  row.className = 'role';
  row.innerHTML = `<label>Роль<input data-role-name value="${escape(role.name)}" maxlength="120" required></label>
    <label>Ставка<input type="number" data-rate value="${escape(role.rate_psh ?? 0)}" min="0" max="1000000" required></label>
    <label>Места<input type="number" data-seats value="${escape(role.seats ?? 1)}" min="1" max="100000" required></label>
    ${locked ? '' : '<button type="button">Убрать</button>'}`;
  if (locked) row.querySelectorAll('input').forEach((input) => { input.readOnly = true; });
  else row.querySelector('button').onclick = () => row.remove();
  container.append(row);
}

function edit(collection, item) {
  const event = collection === 'events';
  const template = document.querySelector(event ? '#event-form' : '#product-form');
  section.replaceChildren(template.content.cloneNode(true));
  const form = section.querySelector('form');
  const locked = event && Boolean(item && (item.chain_program_id != null || item.participants?.length));
  if (item) {
    for (const [key, value] of Object.entries(item)) {
      const field = form.elements.namedItem(key);
      if (field) field.value = field.type === 'datetime-local' ? localInput(value) : value ?? '';
    }
    if (!event) form.elements.stock.closest('label').remove();
  }
  if (event) {
    const roles = form.querySelector('[data-roles]');
    for (const role of item?.roles || []) addRole(roles, role, locked);
    const add = form.querySelector('[data-add-role]');
    add.hidden = locked;
    add.onclick = () => {
      if (roles.children.length < 24) addRole(roles);
    };
    if (locked) {
      for (const key of ['starts_at', 'ends_at', 'budget_psh']) form.elements.namedItem(key).readOnly = true;
    }
  }
  form.querySelector('[data-cancel]').onclick = () => openSection(collection);
  form.onsubmit = (submission) => {
    submission.preventDefault();
    perform(form.querySelector('button:not([type])'), async () => {
      const body = Object.fromEntries(new FormData(form));
      body.photo_url = body.photo_url.trim() || null;
      if (event) {
        body.starts_at = locked ? item.starts_at : new Date(body.starts_at).toISOString();
        body.ends_at = locked ? item.ends_at : new Date(body.ends_at).toISOString();
        body.budget_psh = Number(body.budget_psh);
        body.roles = [...form.querySelectorAll('.role')].map((row) => ({
          name: row.querySelector('[data-role-name]').value,
          rate_psh: row.querySelector('[data-rate]').valueAsNumber,
          seats: row.querySelector('[data-seats]').valueAsNumber,
        }));
      } else {
        body.price_psh = Number(body.price_psh);
        if (!item) body.stock = Number(body.stock);
      }
      const saved = await api('/' + collection + (item ? '/' + item.id : ''), item ? 'PUT' : 'POST', body);
      if (event) await openEvent(saved.id);
      else await openSection(collection);
      message(saved.chain_pending ? 'Операция ожидает подтверждения сети' : 'Сохранено');
    });
  };
}

async function renderCatalog(collection) {
  const items = await api('/' + collection);
  const event = collection === 'events';
  const content = document.createElement('div');
  const markButton = (item) => item.status === 'draft' || item.chain_pending ? ''
    : `<button data-mark="${item.id}">Отметить студента</button>`;
  content.innerHTML = `<h2>${event ? 'Мероприятия' : 'Товары'}</h2>
    <button class="primary" type="button" data-create>${event ? 'Создать мероприятие' : 'Создать товар'}</button>
    ${list(items, (item) => `<article>${item.photo_url ? `<img src="${escape(item.photo_url)}" alt="" loading="lazy">` : ''}
      <h3>${escape(item.title)}</h3><small>${status(item.status)}</small>
      <p>${event ? `${date(item.starts_at)} · ${escape(item.location)} · ${item.chain_program_id == null ? 'лимит' : 'бюджет программы'} ${item.budget_psh} PSH`
        : `${item.price_psh} PSH · остаток ${item.stock} · ${escape(item.pickup_location)}`}</p>
      <div class="actions">${event ? `<button data-event="${item.id}">Открыть</button>` : ''}
        ${item.status === 'archived' ? '' : `
          <button data-edit="${item.id}">Редактировать</button>
          ${event ? markButton(item) : `<button data-stock="${item.id}">Пополнить</button>`}
          <button data-archive="${item.id}">В архив</button>`}</div></article>`)}`;
  content.querySelector('[data-create]').onclick = () => edit(collection);
  content.onclick = (click) => {
    const button = click.target.closest('button');
    if (!button) return;
    if (button.dataset.event || button.dataset.mark) openEvent(button.dataset.event || button.dataset.mark, Boolean(button.dataset.mark));
    if (button.dataset.edit) {
      if (event) perform(button, async () => edit(collection, await api('/events/' + button.dataset.edit)));
      else edit(collection, items.find(({ id }) => id === button.dataset.edit));
    }
    if (button.dataset.archive && confirm(event ? 'Архивировать мероприятие? Приём табелей завершится, остаток резерва вернётся в казну.' : 'Перенести товар в архив?')) {
      perform(button, async () => {
        await api('/' + collection + '/' + button.dataset.archive, 'DELETE');
        await openSection(collection);
      });
    }
    if (button.dataset.stock) {
      const quantity = Number(prompt('На сколько единиц пополнить остаток?'));
      if (!Number.isInteger(quantity) || quantity <= 0) return;
      perform(button, async () => {
        await api('/products/' + button.dataset.stock + '/restock', 'POST', { quantity });
        await openSection(collection);
      });
    }
  };
  return content;
}

function reportCard(report, showEvent = false) {
  const { actions } = report;
  const confirmation = report.confirmation === 'awaiting_approval' ? 'Подтверждён · ждёт выплаты' : labels[report.confirmation];
  const detail = report.status === 'pending' && confirmation ? escape(confirmation) : status(report.status);
  return `<article data-report-key="${escape(report.key)}"><h3>${escape(report.student_name)}</h3>
    ${showEvent ? `<p>${report.event_id ? `<button type="button" data-report-event="${escape(report.event_id)}">${escape(report.event_title)}</button>`
      : `Программа ${report.program + 1}`}</p>` : ''}
    <p>${escape(report.role_name || 'Роль ' + report.role)} · ${Math.floor(report.seconds / 60)} мин · ${report.amount ?? report.expected} PSH</p>
    <small>${detail}</small>
    <p>${report.intervals.map(([start, end]) => `${date(start * 1000)} — ${date(end * 1000)}`).join('<br>')}</p>
    ${report.reason ? `<p>${escape(report.reason)}</p>` : ''}
    ${report.tx ? `<p>Транзакция ${escape(report.tx)}</p>` : ''}
    <div class="actions">
      ${actions.confirm ? '<button type="button" data-report-confirm>Подтвердить табель</button>' : ''}
      ${actions.pay ? `<button type="button" data-report-open="pay">Начислить ${report.expected} PSH</button>` : ''}
      ${actions.pay && report.revision ? `<button type="button" data-permission="${escape(report.case_id)}"
        data-revision="${escape(report.revision)}" data-enable="${!report.authorized_until}" data-amount="${report.expected}">${report.authorized_until
        ? 'Отменить разрешение до '+date(report.authorized_until) : 'Разрешить выплату при обращении на 24 часа'}</button>` : ''}
      ${actions.reject ? '<button type="button" data-report-open="reject">Отклонить</button>' : ''}
    </div>
    ${actions.reject ? `<form data-report-form="reject" hidden>
      <label>Причина отклонения<textarea name="reason" required maxlength="200" rows="2"></textarea></label>
      <div class="actions"><button type="submit">Отклонить табель</button><button type="button" data-report-cancel>Отмена</button></div>
    </form>` : ''}
    ${actions.pay ? `<form data-report-form="pay" hidden>
      <p>Начислить студенту ${report.expected} PSH?</p>
      <div class="actions"><button type="submit">Подтвердить начисление</button><button type="button" data-report-cancel>Отмена</button></div>
    </form>` : ''}
    <p role="alert" data-report-feedback hidden></p>
  </article>`;
}

function bindAttendanceActions(content, path, reload) {
  async function send(card, button, action, reason) {
    const feedback = card.querySelector('[data-report-feedback]');
    feedback.hidden = true;
    button.disabled = true;
    message('');
    try {
      const result = await api(path + '/' + action, 'POST', { key: card.dataset.reportKey, ...(reason && { reason }) });
      await reload();
      const messages = {
        confirm: result.status === 'in_review' ? 'Табель отправлен на анализ' : 'Табель подтверждён',
        reject: 'Табель отклонён',
        pay: result.status === 'approved' || result.status === 'already_paid' ? `Начислено ${result.amount} PSH` : 'Проверьте статус выплаты',
      };
      message(messages[action]);
    } catch (error) {
      feedback.textContent = error.message;
      feedback.hidden = false;
    } finally { button.disabled = false; }
  }
  content.addEventListener('click', (click) => {
    const button = click.target.closest('button');
    const card = button?.closest('[data-report-key]');
    if (!card) return;
    if (button.dataset.permission) {
      const {permission,revision,enable,amount}=button.dataset;
      const enabled=enable==='true';
      if (enabled && !confirm('Разрешить автоматическое начисление '+amount+' PSH по этому табелю при новом обращении о непоступлении? Разрешение действует 24 часа.')) return;
      return perform(button,async()=>{
        await api('/cases/'+encodeURIComponent(permission)+'/authorization','PUT',{revision,enabled});
        await reload();
      });
    }
    if (button.dataset.reportEvent) openEvent(button.dataset.reportEvent);
    if (button.hasAttribute('data-report-confirm')) send(card, button, 'confirm');
    if (button.dataset.reportOpen || button.hasAttribute('data-report-cancel')) {
      for (const form of card.querySelectorAll('[data-report-form]')) form.hidden = form.dataset.reportForm !== button.dataset.reportOpen;
      card.querySelector('form:not([hidden]) textarea, form:not([hidden]) button[type="submit"]')?.focus();
    }
  });
  content.addEventListener('submit', (submission) => {
    const form = submission.target;
    const action = form.dataset.reportForm;
    if (!action) return;
    submission.preventDefault();
    const reason = form.elements.reason?.value.trim();
    if (action === 'reject' && !reason) {
      const feedback = form.closest('[data-report-key]').querySelector('[data-report-feedback]');
      feedback.textContent = 'Укажите причину отклонения';
      feedback.hidden = false;
      return;
    }
    send(form.closest('[data-report-key]'), form.querySelector('button[type="submit"]'), action, reason);
  });
}

function bindIssuer(panel,id) {
  const path='/events/'+id+'/issuer/';
  panel.innerHTML=`<h3>Заявка эмитенту</h3>
    <p>Один участник на строку. Укажите точное имя из табеля или адрес кошелька и основание.
    Размер награды рассчитает сервер.</p>
    <label>Текст заявки<textarea rows="4" maxlength="10000" placeholder="Иван Петров — помог с регистрацией участников"></textarea></label>
    <label>Excel или голосовое сообщение<input type="file" accept=".xlsx,.ogg,.oga,.wav,.webm"></label>
    <p>Excel с одним листом, без заголовка и формул. В первом столбце имя, во втором основание.
    До 25 строк. Аудио OGG, WAV или WebM до минуты. Размер файла до 600 КБ.</p>
    <button type="button" data-preview>Проверить и рассчитать</button>
    <div data-drafts aria-live="polite"></div>`;
  const input=panel.querySelector('textarea'), file=panel.querySelector('input');
  const preview=panel.querySelector('[data-preview]'), drafts=panel.querySelector('[data-drafts]');
  const clear=()=>drafts.replaceChildren();
  input.oninput=clear;
  file.onchange=()=>perform(file,async()=>{
    const [item]=file.files;
    if (!item) return;
    clear();
    file.value='';
    if(item.size>600000) throw Error('Размер файла превышает 600 КБ');
    if(!/\.(xlsx|ogg|oga|webm|wav)$/i.test(item.name)) throw Error('Выберите Excel, OGG, WAV или WebM');
    const kind=/\.xlsx$/i.test(item.name)?'xlsx':'voice';
    const encoded=await new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(reader.result.split(',')[1]);
      reader.onerror=()=>reject(Error('Не удалось прочитать файл'));
      reader.readAsDataURL(item);
    });
    input.disabled=preview.disabled=true;
    try {
      const result=await api(path+'import','POST',{kind,encoded});
      input.value=result.text;
      clear();
      message('Проверьте текст из файла перед расчётом');
    } finally { input.disabled=preview.disabled=false; }
  });
  preview.onclick=()=>perform(preview,async()=>{
    clear();
    const text=input.value;
    const items=await api(path+'preview','POST',{text});
    if (text!==input.value) return;
    for (const item of items) {
      const card=document.createElement('article');
      card.innerHTML=`<h3>${escape(item.student)} · ${item.amount} PSH</h3>
        <p>${escape(item.event)} · ${escape(item.role)} · ${escape(item.address)}</p>
        <p>${escape(item.reason)}</p><p>${item.seconds} с × ${item.rate} PSH/ч ÷ 3600, с округлением вниз</p>
        <button type="button">Подтвердить табель и передать эмитенту</button>
        <p>Выплату нужно подтвердить отдельно в табеле. Заявка действует 5 минут.</p>`;
      const button=card.querySelector('button');
      button.onclick=()=>perform(button,async()=>{
        const {reason,expires,token}=item;
        const result=await api(path+'confirm','POST',{reason,expires,token});
        button.replaceWith(document.createTextNode(result.status==='awaiting_approval'?'Проверено эмитентом':'Заявка на проверке'));
        if(!drafts.querySelector('button')) await openEvent(id);
      });
      drafts.append(card);
    }
  });
}

async function openEvent(id, scanner = false) {
  const version = ++sectionVersion;
  section.textContent = 'Загрузка…';
  let event;
  try { event = await api('/events/' + id); }
  catch (error) {
    if (version === sectionVersion) {
      message(error.message, true);
      await openSection('events');
    }
    return;
  }
  if (version !== sectionVersion) return;
  const roleOf = (id) => event.roles.find((entry) => entry.position === id)?.name || 'Участник';
  const content = document.createElement('div');
  content.innerHTML = `<button data-back>К мероприятиям</button>
    <h2>${escape(event.title)}</h2><p>${status(event.status)} · ${date(event.starts_at)} — ${date(event.ends_at)} · ${escape(event.location)}</p>
    ${event.program_budget ? `<p>Программа Ganache №${event.chain_program_id} · остаток ${event.program_budget.remaining} из ${event.program_budget.reserved} PSH</p>`
      : event.roles.some((role) => role.rate_psh > 0) ? '<p>Бюджет ещё не зарезервирован. Откройте редактирование и сохраните мероприятие в статусе «Опубликовано».</p>' : ''}
    ${event.chain_pending ? '<p>Операция ожидает подтверждения сети.</p><button data-refresh>Обновить</button>' : ''}
    ${event.status === 'archived' || event.chain_pending ? '' : `<div class="actions">
      <button data-edit>Редактировать</button>${event.status === 'draft' ? '' : '<button data-scanner>Отметить студента</button>'}
    </div>`}
    <h3>Отмечено · ${event.participants.filter((entry) => entry.checked_in_at).length} из ${event.participants.length}</h3>
    ${list(event.participants, (entry) => `<article><h3>${escape(entry.display_name || entry.address)}</h3>
      <p>${escape(roleOf(entry.role_position))}${entry.group_name ? ' · ' + escape(entry.group_name) : ''}</p>
      ${entry.checked_in_at ? `<p>Присутствие отмечено · ${date(entry.checked_in_at)}</p>` : ''}
      ${entry.paid ? '<small>Начислено</small>' : ''}</article>`)}
    <section data-issuer></section>
    <h3>Табели</h3>${list(event.reports, (report) => reportCard(report))}`;
  if (event.can_issue && event.reports.some(r=>r.actions.confirm))
    bindIssuer(content.querySelector('[data-issuer]'),id);
  if (event.reviewers) {
    const panel = document.createElement('section');
    panel.innerHTML = '<h3>Организаторы Telegram</h3>' + list(event.reviewers, r =>
      `<article><b>${escape(r.name)}</b> · ${escape(r.uid)} <button data-remove="${escape(r.uid)}">Снять</button></article>`) +
      '<form><label>Telegram ID из команды /id<input name="uid" inputmode="numeric" pattern="[1-9][0-9]{0,15}" required></label>' +
      '<button type="submit">Назначить на мероприятие</button></form>';
    const change = (button, uid, enabled) => perform(button, async () => {
      await api('/events/' + id + '/reviewers', 'PUT', {uid,enabled});
      await openEvent(id);
    });
    panel.querySelector('form').onsubmit = e => {
      e.preventDefault();
      change(e.submitter, e.target.elements.uid.value, true);
    };
    for (const button of panel.querySelectorAll('[data-remove]')) button.onclick = () => change(button,button.dataset.remove,false);
    content.append(panel);
  }
  content.querySelector('[data-back]').onclick = () => openSection('events');
  content.querySelector('[data-refresh]')?.addEventListener('click', () => openEvent(id));
  content.querySelector('[data-edit]')?.addEventListener('click', () => edit('events', event));
  const mark = () => scanStudent(event.title, async (token, dialog, label) => {
    const student = await api('/events/' + id + '/check-in', 'POST', { token });
    label.textContent = 'Присутствие отмечено · ' + studentName(student);
    if (version === sectionVersion) await openEvent(id);
    const next = document.createElement('button');
    next.textContent = 'Следующий студент';
    next.onclick = () => {
      dialog.close();
      section.querySelector('[data-scanner]')?.click();
    };
    dialog.querySelector('[data-result]').append(next);
  });
  content.querySelector('[data-scanner]')?.addEventListener('click', mark);
  bindAttendanceActions(content, '/events/' + id + '/reports', () => openEvent(id));
  section.replaceChildren(content);
  if (scanner && content.querySelector('[data-scanner]')) mark();
}

async function renderAccounts() {
  const admins = await api('/accounts');
  const content = document.createElement('div');
  content.innerHTML = `<h2>Администраторы</h2><form>
    <label>Логин<input name="login" required pattern="[a-zA-Z0-9_.\\-]{3,48}"></label>
    <label>Имя<input name="name" required maxlength="120"></label>
    <button>Создать приглашение</button>
    <label data-invite hidden>Ссылка на приглашение<input readonly></label></form>
    ${list(admins, (admin) => `<article><h3>${escape(admin.display_name)}</h3><p>${escape(admin.login_normalized)}</p>
      ${admin.disabled_at ? '<small>Доступ отключён</small>' : admin.can_manage_admins ? '<small>Управление администраторами</small>'
        : `<button type="button" data-disable="${admin.id}">Отключить</button>`}</article>`)}`;
  const form = content.querySelector('form');
  form.onsubmit = (submission) => {
    submission.preventDefault();
    perform(form.querySelector('button'), async () => {
      const invite = await api('/accounts', 'POST', Object.fromEntries(new FormData(form)));
      const output = form.querySelector('[data-invite]');
      output.hidden = false;
      output.querySelector('input').value = location.origin + '/admin/#' + new URLSearchParams({
        login: invite.login_normalized, token: invite.token,
      });
      output.querySelector('input').select();
      message('Ссылка действует 24 часа. Передайте её преподавателю лично.');
    });
  };
  for (const button of content.querySelectorAll('[data-disable]')) {
    button.onclick = () => {
      if (confirm('Отключить доступ и завершить сессии администратора?')) {
        perform(button, async () => {
          await api('/accounts/' + button.dataset.disable, 'DELETE');
          await openSection('accounts');
        });
      }
    };
  }
  return content;
}

function studentName(student) {
  return [student.display_name, student.group_name].filter(Boolean).join(' · ');
}

function orderSummary(order) {
  return `<h3>Заказ ${escape(order.id)}</h3>
    <p>${order.picked_up_at ? 'Выдан ' + date(order.picked_up_at) : order.status === 'paid' ? 'К выдаче' : status(order.status)} · ${escape(order.total_psh)} PSH</p>
    ${order.items.map((item) => `<p>${escape(item.title)} × ${item.quantity} · ${escape(item.pickup_location)}</p>`).join('')}
    <small>${date(order.created_at)}</small>`;
}

async function renderOrders() {
  const orders = await api('/orders');
  const content = document.createElement('div');
  content.innerHTML = `<h2>Заказы</h2><button data-order-scan="">Сканировать QR студента</button>
    ${list(orders, (order) => `<article>${orderSummary(order)}
      ${order.status === 'paid' && !order.picked_up_at ? `<div class="actions"><button data-order-scan="${escape(order.id)}">Сканировать QR</button></div>` : ''}
    </article>`)}`;
  content.onclick = (click) => {
    const button = click.target.closest('[data-order-scan]');
    if (!button) return;
    const id = button.dataset.orderScan;
    scanStudent('Выдача заказов', async (token, dialog, label) => {
      const result = await api('/orders/by-qr', 'POST', { token });
      const ready = result.orders.filter((order) => !id || order.id === id);
      if (!ready.length && id) throw new Error('Этот заказ недоступен для выдачи данному студенту');
      label.textContent = studentName(result.student) + (ready.length ? ' · Сверьте получателя и состав заказа' : ' · Нет заказов к выдаче');
      const output = dialog.querySelector('[data-result]');
      for (const order of ready) {
        const card = document.createElement('article');
        card.innerHTML = orderSummary(order) + '<div class="actions"><button>Выдать заказ</button></div><p role="status"></p>';
        const confirm = card.querySelector('button');
        confirm.onclick = async () => {
          confirm.disabled = true;
          try {
            const issued = await api('/orders/' + order.id + '/pickup', 'POST', { confirmation: order.confirmation.token });
            card.textContent = 'Заказ выдан · ' + date(issued.picked_up_at);
            await openSection('orders');
          } catch (error) {
            card.querySelector('[role=status]').textContent = error.message;
            confirm.disabled = false;
          }
        };
        output.append(card);
      }
    });
  };
  return content;
}

const overviewItems = [['events', 'Мероприятия'], ['products', 'Товары'], ['attendance', 'Табели'], ['cases', 'Обращения'], ['orders', 'Заказы']];
const titles = Object.fromEntries(overviewItems);
const transactionLabels = {
  transfer: 'Перевод', 'order-payment': 'Оплата заказа', grant: 'Начисление из казны',
  reward: 'Награда за участие', mint: 'Выпуск PSH', order: 'Резерв заказа',
  'order-refund': 'Возврат за заказ', sale: 'Выручка за заказ',
  'program-reserve': 'Резерв программы', 'program-release': 'Возврат резерва в казну',
};
const adminHref = (name, query = {}) => {
  const search = new URLSearchParams(query).toString();
  return '#' + name + (search ? '?' + search : '');
};

async function renderTransactions(query) {
  const filters = {};
  for (const key of ['kind', 'wallet']) {
    const value = query.get(key);
    if (value) filters[key] = value;
  }
  const cursor = query.get('cursor');
  const search = new URLSearchParams({ ...filters, ...(cursor && { cursor }) });
  const data = await api('/transactions?' + search);
  const content = document.createElement('div');
  const options = [['', 'Все операции'], ...Object.entries(transactionLabels)];
  content.innerHTML = `<h2>Журнал операций</h2>
    <form data-journal-filter>
      <div class="grid"><label>Тип операции<select name="kind">${options.map(([kind, label]) =>
        `<option value="${kind}" ${(filters.kind || '') === kind ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <label>Адрес кошелька<input name="wallet" value="${escape(filters.wallet)}" placeholder="0x…" pattern="0x[0-9a-fA-F]{40}"></label></div>
      <div class="actions"><button>Применить фильтры</button><a href="#transactions">Сбросить</a></div>
    </form>
    ${data.items.length ? list(data.items, (operation) => `<article>
      <h3>${escape(transactionLabels[operation.kind] || operation.kind)} · ${escape(operation.amount)} PSH</h3>
      <p>${date(operation.time * 1000)} · <a href="${escape(adminHref('explorer', { block: operation.block, tx: operation.hash }))}">Блок ${operation.block}</a></p>
      ${operation.order_id ? `<p>Заказ <code>${escape(operation.order_id)}</code></p>` : ''}
      ${['program-reserve', 'program-release', 'reward'].includes(operation.kind)
        ? `<p>Программа №${escape(operation.reference)}</p>` : ''}
      ${operation.movements.map((entry) => `<p>${entry.delta > 0 ? '+' : '−'}${Math.abs(entry.delta)} PSH ·
        ${escape(entry.name)} · <code>${escape(entry.address)}</code></p>`).join('')}
      </article>`) : '<p>В этом диапазоне нет операций по выбранным фильтрам.</p>'}
    ${data.next_cursor ? `<a href="${escape(adminHref('transactions', { ...filters, cursor: data.next_cursor }))}">Более ранние операции</a>` : ''}`;
  content.querySelector('[data-journal-filter]').onsubmit = (event) => {
    event.preventDefault();
    const form = Object.fromEntries(new FormData(event.currentTarget));
    const next = Object.fromEntries(Object.entries(form).filter(([, value]) => value));
    navigateSection('transactions', next);
  };
  return content;
}

async function renderExplorer(query) {
  const before = query.get('block');
  const transaction = query.get('tx');
  const args = before == null ? '' : '?' + new URLSearchParams({ before });
  const data = await api('/network/blocks' + args);
  const oldest = data.blocks.at(-1)?.number;
  const content = document.createElement('div');
  content.innerHTML = `<h2>Обозреватель блоков</h2>
    <p class="network-context">Сеть ${data.chainId} · высота ${data.head} · контракт <code>${escape(data.contract)}</code></p>
    <form data-block-search><div class="actions">
      <label>Номер блока<input name="block" type="number" min="0" max="${data.head}" value="${escape(before)}" required></label>
      <button>Перейти к блоку</button><a href="#explorer">Последние блоки</a>
    </div></form>
    ${list(data.blocks, (block) => `<article><h3>Блок ${block.number}</h3>
      <p>${date(block.time * 1000)} · <code>${escape(block.hash)}</code></p>
      ${block.txs.length ? block.txs.map((tx) => `<div class="chain-entry" ${tx.hash === transaction ? 'data-highlight' : ''}>
        <p><b>${escape(tx.method)}</b> · ${tx.status ? 'Подтверждена' : 'Отклонена'}</p>
        <p>${escape(tx.fromName)} · <code>${escape(tx.from)}</code></p>
        ${tx.args ? `<p>${escape(tx.args)}</p>` : ''}
        <p><code>${escape(tx.hash)}</code></p></div>`).join('') : '<p>Пустой блок.</p>'}
      </article>`)}
    ${oldest > 0 ? `<a href="${adminHref('explorer', { block: oldest - 1 })}">Более ранние блоки</a>` : ''}`;
  content.querySelector('[data-block-search]').onsubmit = (event) => {
    event.preventDefault();
    navigateSection('explorer', { block: event.currentTarget.elements.block.value });
  };
  return content;
}

const caseTopics = { reward:'Начисление за мероприятие', order:'Заказ', transfer:'Перевод', other:'Другое' };
function caseCard(item) {
  const active = ['open','waiting_organizer','needs_review','in_review','awaiting_approval'].includes(item.status);
  const processing = item.automatic || (item.status === 'in_review' && item.evidence && Date.now() / 1000 - item.createdAt < 240);
  const manual = active && !processing;
  const options = item.options.filter(report => report.status === 'pending' && report.amount > 0);
  const outcome = manual ? 'Нужно решение администратора' : status(item.status);
  const note = item.arbiterComment || (!item.checkedBy && (item.review?.model_explanation || item.review?.explanation)) ||
    (processing ? 'Сверяю табель и историю начислений.' : manual
      ? 'Недостаточно данных для автоматического решения. Проверьте обращение вручную.'
      : (item.checkedBy ? 'Обращение рассмотрел администратор.' : item.answer));
  return `<article ${manual ? 'class="case-active"' : ''}>
    <h3 title="${escape(item.id)}">Обращение № ${escape(item.id.slice(0,8))} · ${escape(caseTopics[item.topic] || item.topic)}</h3>
    <small>${date(item.createdAt * 1000)} · ${item.source === 'telegram' ? 'Telegram' : 'Сайт'}</small>
    <p>${escape(item.text)}</p>
    <p><small>${escape(item.address)} ${escape(item.ref)}</small></p>
    <p><b>Результат</b> · ${outcome} ${item.amount != null ? '· '+escape(item.amount)+' PSH' : ''}</p>
    <p><b>Арбитр</b> · ${escape(note || 'Комментария нет')}</p>
    ${item.answer && note !== item.answer ? `<p><b>Решение</b> · ${escape(item.answer)}</p>` : ''}
    ${item.tx ? `<p><code>${escape(item.tx)}</code></p>` : ''}
    ${manual ? `<form data-case="${escape(item.id)}">
      ${options.length ? `<label>Операция эмитента<select name="report">
        <option value="">Выберите табель для начисления</option>
        ${options.map(r=>`<option ${options.length === 1 ? 'selected' : ''} value="${escape(r.key)}" data-version="${escape(r.version)}">${escape(r.title)} · ${r.minutes} мин · ${r.amount} PSH</option>`).join('')}
      </select></label>` : '<small>Нет доступного табеля для начисления.</small>'}
      <label>Решение администратора<textarea name="reason" placeholder="Опишите операцию и её основание или причину закрытия" rows="2" required maxlength="400"></textarea></label>
      <div class="actions">${options.length ? '<button value="issue">Передать эмитенту</button>' : ''}
        <button value="resolve">Закрыть без выплаты</button></div>
      <p data-result role="status"></p>
    </form>` : ''}</article>`;
}

function bindCaseActions(content) {
  content.oninput = event => {
    const form = event.target.form;
    if (form) form.querySelector('[data-result]').replaceChildren();
  };
  content.onsubmit = (event) => {
    event.preventDefault();
    const form = event.target;
    const button = event.submitter;
    if (!button || form.dataset.busy) return;
    const action = button.value;
    const reason = form.elements.reason.value.trim();
    const output = form.querySelector('[data-result]');
    if (!reason) return output.textContent = 'Напишите решение.';
    const body = {action,reason};
    if (action === 'issue') {
      const option = form.elements.report.selectedOptions[0];
      if (!option.value) return output.textContent = 'Выберите табель.';
      Object.assign(body,{key:option.value,version:option.dataset.version});
    }
    form.dataset.busy = '1';
    perform(button, async () => {
      try {
        const url = '/cases/' + encodeURIComponent(form.dataset.case) + '/actions';
        const confirmed = button.dataset.confirmed === 'yes';
        output.textContent = 'Проверяем…';
        if (action === 'issue' && !confirmed) {
          const preview = await api(url,'POST',{...body,action:'checkIssue'});
          const submit = document.createElement('button');
          submit.type = 'submit';
          submit.value = 'issue';
          submit.dataset.confirmed = 'yes';
          submit.textContent = 'Подтвердить начисление ' + preview.amount + ' PSH';
          output.replaceChildren(submit);
          return;
        }
        const result = await api(url, 'POST', body);
        await openSection('cases');
        message(status(result.status));
      } catch (error) {
        output.textContent = error.message;
        throw error;
      } finally { delete form.dataset.busy; }
    });
  };
}

async function renderSection(name, query) {
  if (name === 'events' || name === 'products') return renderCatalog(name);
  if (name === 'accounts') return renderAccounts();
  if (name === 'orders') return renderOrders();
  if (name === 'transactions') return renderTransactions(query);
  if (name === 'explorer') return renderExplorer(query);
  const content = document.createElement('div');
  if (name === 'overview') {
    const groups = await Promise.all(overviewItems.map(async ([key, title]) => {
      const items = await api('/' + key);
      return [key, title, key === 'cases' ? items.filter(c => ['site','telegram'].includes(c.source)).length : items.length];
    }));
    content.innerHTML = `<h2>Обзор</h2><div class="grid">${groups.map(([key, title, count]) =>
      `<button data-overview="${key}">${title} · ${count}</button>`).join('')}</div>`;
    content.onclick = (click) => { if (click.target.dataset.overview) openSection(click.target.dataset.overview); };
  } else if (name === 'network') {
    const state = await api('/network');
    content.innerHTML = `<h2>Участники, казна и сеть</h2><div class="actions"><a href="#transactions">Журнал операций</a>
      <a href="#explorer">Обозреватель блоков</a></div>
      <p>Участников в снимке: ${state.members.length}. Средства партнёра: ${state.partnerBalance} PSH.</p>
      ${list(state.members, (member) => `<article><h3>${escape(member.name)}</h3>
        <p>${escape(member.address)}</p><p>${member.balance} PSH · ${member.active ? 'Допущен' : 'Приостановлен'}</p></article>`)}`;
  } else {
    const items = await api('/' + name);
    const rows = name === 'cases' ? items.filter(item => ['site','telegram'].includes(item.source)) : items;
    const renderers = {
      attendance: (report) => reportCard(report, true),
      cases: caseCard,
    };
    content.innerHTML = `<h2>${titles[name]}</h2>${list(rows, renderers[name])}`;
    if (name === 'attendance') bindAttendanceActions(content, '/attendance', () => openSection('attendance'));
    if (name === 'cases') {
      const refresh = document.createElement('button');
      refresh.textContent = 'Обновить';
      refresh.onclick = () => openSection('cases');
      content.querySelector('h2').after(refresh);
      bindCaseActions(content);
    }
  }
  return content;
}

async function openSection(name, query = new URLSearchParams()) {
  const version = ++sectionVersion;
  for (const button of navigation.querySelectorAll('[data-section]')) {
    if (button.dataset.section === name) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  section.textContent = 'Загрузка…';
  try {
    const view = await renderSection(name, query);
    if (version === sectionVersion) section.replaceChildren(view);
  } catch (error) {
    if (version === sectionVersion) {
      section.textContent = '';
      if (error.status === 401) showLogin();
      message(error.message, true);
    }
  }
}

function openAdminRoute() {
  const [name, search = ''] = location.hash.slice(1).split('?');
  const sectionName = [...navigation.querySelectorAll('[data-section]')].some((button) => !button.hidden && button.dataset.section === name)
    ? name : 'overview';
  return openSection(sectionName, new URLSearchParams(search));
}

function navigateSection(name, query = {}) {
  const hash = adminHref(name, query);
  if (location.hash === hash) openAdminRoute();
  else location.hash = hash;
}

function showLogin() {
  ++sectionVersion;
  navigation.hidden = logout.hidden = true;
  section.replaceChildren();
  loginForm.hidden = false;
}

function showAdmin(admin) {
  loginForm.hidden = activationForm.hidden = true;
  navigation.hidden = logout.hidden = false;
  navigation.querySelector('[data-section="accounts"]').hidden = !admin.can_manage_admins;
  return openAdminRoute();
}

navigation.onclick = (click) => {
  const name = click.target.dataset.section;
  if (name) navigateSection(name);
};
window.addEventListener('hashchange', () => { if (!navigation.hidden) openAdminRoute(); });
loginForm.onsubmit = (event) => {
  event.preventDefault();
  perform(loginForm.querySelector('button'), async () => {
    const admin = await api('/auth/login', 'POST', Object.fromEntries(new FormData(loginForm)));
    loginForm.reset();
    await showAdmin(admin);
  });
};
activationForm.onsubmit = (event) => {
  event.preventDefault();
  perform(activationForm.querySelector('button'), async () => {
    await api('/auth/activate', 'POST', { ...Object.fromEntries(new FormData(activationForm)), token: inviteParams.get('token') });
    activationForm.hidden = true;
    history.replaceState(null, '', '/admin/');
    showLogin();
    message('Приглашение активировано. Войдите с новым паролем.');
  });
};
logout.onclick = () => perform(logout, async () => { await api('/auth/logout', 'POST'); showLogin(); });
if (inviteParams.has('token') && inviteParams.has('login')) {
  activationForm.elements.login.value = inviteParams.get('login');
  activationForm.hidden = false;
} else {
  api('/auth/me').then(showAdmin).catch((error) => {
    showLogin();
    if (error.status !== 401) message(error.message, true);
  });
}
