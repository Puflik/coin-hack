import { compile } from '../scripts/compile.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Interface, Wallet, hexlify, randomBytes } from 'ethers';

const baseUrl = process.env.PSH_MANAGEMENT_TEST_URL;
const origin = process.env.PSH_MANAGEMENT_TEST_ORIGIN || baseUrl;
const adminLogin = process.env.PSH_ADMIN_LOGIN;
const adminPassword = process.env.PSH_ADMIN_PASSWORD;

test('администратор, магазин, запись на мероприятие и однократная выплата', {
  skip: !(baseUrl && adminLogin && adminPassword) && 'Нужен отдельный запущенный тестовый стенд с основным админом',
  timeout: 90000,
}, async () => {
  const anonymous = {};
  const admin = {};
  const invitee = {};
  const student = {};
  const other = {};
  async function request(client, path, method = 'GET', body, status = 200, requestOrigin = origin) {
    const response = await fetch(baseUrl + path, {
      method,
      headers: {
        origin: requestOrigin, ...(client.cookie && { cookie: client.cookie }),
        ...(body && { 'content-type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
    });
    const cookie = response.headers.get('set-cookie');
    if (cookie) client.cookie = cookie.split(';')[0];
    if (response.status === 204) {
      assert.equal(response.status, status);
      return;
    }
    const value = await response.json();
    assert.equal(response.status, status, `${method} ${path}: ${value.code || value.error || ''} ${value.message || ''}`);
    return value;
  }
  const api = (client, path, ...args) => request(client, '/api/v1' + path, ...args);
  const signing = client => api(client, '/student/wallet/signing');
  const snapshotFor = async client => {
    const wallet = await api(client, '/student/wallet');
    const { stats } = await api(admin, '/admin/network');
    const { items } = await api(client, '/student/transactions');
    return { ...await signing(client), me: { balance: wallet.available }, stats, history: items };
  };
  assert.equal((await request(anonymous, '/health')).status, 'ok');
  for (const path of ['/', '/admin/', '/index.html', '/contract.json']) await request(anonymous, path, 'GET', undefined, 404);
  const { paths } = await request(anonymous, '/docs/json');
  assert.ok(paths['/api/v1/student/orders/{id}/payment'].post);
  assert.ok(paths['/api/v1/admin/events/{id}'].put);
  assert.ok(paths['/api/v1/admin/transactions'].get);
  assert.ok(paths['/api/v1/admin/network/blocks'].get);

  await api(anonymous, '/admin/events', 'GET', undefined, 401);
  await api(anonymous, '/admin/transactions', 'GET', undefined, 401);
  await api(anonymous, '/admin/network/blocks', 'GET', undefined, 401);
  await request(anonymous, '/api', 'POST', { method: 'explorer', args: [] }, 404);
  const primaryAdmin = await api(admin, '/admin/auth/login', 'POST', { login: adminLogin, password: adminPassword });
  assert.match(admin.cookie, /^pshik_admin=/);
  await api(admin, '/student/cart', 'GET', undefined, 401);
  await api(admin, '/admin/events', 'GET', undefined, 403, 'https://other.invalid');
  const login = 'fixture-' + randomUUID();
  const password = 'invite-test-password-36';
  const invite = await api(admin, '/admin/accounts', 'POST', { login, name: 'Тестовый преподаватель' }, 201);
  await api(anonymous, '/admin/auth/activate', 'POST', { login, password, token: invite.token }, 204);
  await api(anonymous, '/admin/auth/activate', 'POST', { login, password, token: invite.token }, 400);
  await api(invitee, '/admin/auth/login', 'POST', { login, password });
  await api(invitee, '/admin/accounts', 'GET', undefined, 403);

  const eventInput = {
    title: 'Тестовое событие', description: 'Описание', photo_url: null, location: 'Аудитория', organizer: 'Кафедра',
    rules: 'Правила', starts_at: '2030-01-01T10:00:00Z', ends_at: '2030-01-01T11:00:00Z', budget_psh: 50,
    status: 'draft', roles: [{ name: 'Участник', rate_psh: 5, seats: 10 }],
  };
  await api(anonymous, '/admin/events', 'POST', eventInput, 401);
  const event = await api(invitee, '/admin/events', 'POST', eventInput, 201);
  await api(anonymous, '/events/' + event.id, 'GET', undefined, 404);
  const published = await api(admin, '/admin/events/' + event.id, 'PUT', { ...eventInput, status: 'published' });
  assert.equal(published.roles[0].seats, 10);
  assert.equal((await api(anonymous, '/events/' + event.id)).title, eventInput.title);
  await api(admin, '/admin/events/' + event.id, 'DELETE', undefined, 204);
  await api(anonymous, '/events/' + event.id, 'GET', undefined, 404);
  await api(admin, '/admin/accounts/' + invite.id, 'DELETE');
  await api(invitee, '/admin/events', 'GET', undefined, 401);

  const productInput = {
    title: 'Товар для теста', description: '', category: 'shops', price_psh: 7, stock: 5,
    pickup_location: 'Кампус', pickup_details: 'В рабочие часы', status: 'active',
  };
  const product = await api(admin, '/admin/products', 'POST', productInput, 201);
  const second = await api(admin, '/admin/products', 'POST', { ...productInput, title: 'Второй товар', price_psh: 3 }, 201);
  const { stock, ...productDetails } = productInput;
  assert.equal((await api(admin, '/admin/products/' + product.id, 'PUT', { ...productDetails, description: 'Детали' })).stock, stock);
  assert.equal((await api(admin, '/admin/products/' + product.id + '/restock', 'POST', { quantity: 1 })).stock, 6);

  async function makeStudent(client) {
    const wallet = Wallet.createRandom();
    const { message } = await api(client, '/auth/challenge', 'POST', {address: wallet.address});
    await api(client, '/auth/register', 'POST', {
      login: 'student-' + randomUUID(), proof: hexlify(randomBytes(32)).slice(2), name: 'Студент', group: 'РИ-123456',
      keystore: await wallet.encrypt('test-keystore-password'), address: wallet.address, signature: await wallet.signMessage(message),
    });
    return wallet;
  }
  const wallet = await makeStudent(student);
  const otherWallet = await makeStudent(other);
  const snapshot = await snapshotFor(student);
  await api(student, '/admin/products', 'POST', productInput, 401);
  await api(student, '/admin/transactions', 'GET', undefined, 401);
  await api(student, '/admin/network/blocks', 'GET', undefined, 401);
  await request(student, '/api', 'POST', { method: 'explorer', args: [] }, 404);
  await api(student, '/student/cart/' + product.id, 'PUT', { quantity: 2 });
  await api(student, '/student/cart/' + second.id, 'PUT', { quantity: 1 });
  assert.equal((await api(other, '/student/cart')).items.length, 0);
  const quote = await api(student, '/student/cart/checkout', 'POST', { checkout_id: randomUUID() });
  assert.equal(Number(quote.total_psh), 17);
  await api(other, '/student/orders/' + quote.id, 'GET', undefined, 404);
  const artifact = await compile();
  const contract = new Interface(artifact.abi);
  const nonce = (await signing(student)).nonce;
  const sign = (args) => wallet.signTransaction({
    to: snapshot.contract, chainId: snapshot.chainId, nonce, type: 0, gasLimit: 3000000, gasPrice: 0,
    data: contract.encodeFunctionData('transfer', args),
  });
  const invalid = await sign([quote.transfer_args[0], 1, quote.transfer_args[2]]);
  await api(student, '/student/orders/' + quote.id + '/payment', 'POST', { raw_transaction: invalid }, 422);
  const raw = await sign(quote.transfer_args);
  const partnerBefore = (await api(admin, '/admin/network')).partnerBalance;
  const order = await api(student, '/student/orders/' + quote.id + '/payment', 'POST', { raw_transaction: raw });
  assert.equal(order.status, 'paid');
  const replay = await api(student, '/student/orders/' + quote.id + '/payment', 'POST', { raw_transaction: raw });
  assert.equal(replay.payment_tx_hash, order.payment_tx_hash);
  const afterPurchase = await snapshotFor(student);
  assert.equal(afterPurchase.me.balance, snapshot.me.balance - 17);
  assert.equal(afterPurchase.stats.supply, snapshot.stats.supply);
  assert.equal(afterPurchase.stats.audit, true);
  assert.equal((await api(admin, '/admin/network')).partnerBalance, partnerBefore + 17);
  const listedOrder = (await api(student, '/student/orders')).find((entry) => entry.id === order.id);
  assert.equal(listedOrder.items.length, 2);
  assert.equal(listedOrder.payment_tx_hash, order.payment_tx_hash);
  const details = await api(student, '/student/orders/' + order.id);
  assert.equal(details.payment_receipt.hash, order.payment_tx_hash);
  const personal = afterPurchase.history.find((entry) => entry.tx === order.payment_tx_hash);
  assert.equal(personal.kind, 'order-payment');
  assert.equal(personal.orderId, order.id);
  // The other student has their own registration grant in demo mode.
  assert.ok(!(await snapshotFor(other)).history.some(entry => entry.tx === order.payment_tx_hash));
  await api(other, '/student/transactions/' + encodeURIComponent(personal.id), 'GET', undefined, 404);
  const block = await api(admin, `/admin/network/blocks?before=${details.payment_receipt.block}&limit=1`);
  assert.ok(block.blocks[0].txs.some((transaction) => transaction.hash === order.payment_tx_hash && transaction.method === 'transfer'));
  const journal = await api(admin, '/admin/transactions');
  const matching = journal.items.filter((entry) => entry.hash === order.payment_tx_hash);
  assert.equal(matching.length, 1);
  assert.equal(matching[0].kind, 'order-payment');
  assert.equal(matching[0].order_id, order.id);
  assert.equal(matching[0].amount, 17);
  assert.deepEqual(matching[0].movements.map((entry) => entry.delta).sort((a, b) => a - b), [-17, 17]);
  assert.ok(journal.items.some((entry) => entry.kind === 'program-release' && entry.reference === published.chain_program_id));
  assert.ok(journal.items.some((entry) => entry.kind === 'mint'));
  const filtered = await api(admin, '/admin/transactions?kind=order-payment&wallet=' + wallet.address);
  assert.deepEqual(filtered.items.map((entry) => entry.hash), [order.payment_tx_hash]);
  const firstPage = await api(admin, '/admin/transactions?limit=1');
  assert.equal(firstPage.items[0].hash, order.payment_tx_hash);
  assert.ok(firstPage.next_cursor);
  const older = await api(admin, '/admin/transactions?limit=1&cursor=' + firstPage.next_cursor);
  assert.equal(older.items.length, 1);
  assert.notEqual(older.items[0].hash, order.payment_tx_hash);
  await api(other, '/student/orders/' + order.id, 'GET', undefined, 404);
  assert.equal((await api(student, '/student/cart')).items.length, 0);
  assert.equal((await api(anonymous, '/products/' + product.id)).stock, 4);
  assert.equal((await api(anonymous, '/products/' + second.id)).stock, 4);
  await api(admin, '/admin/products/' + product.id, 'PUT', { ...productDetails, pickup_location: 'Новый адрес' });
  assert.equal((await api(student, '/student/orders/' + order.id)).items.find((item) => item.product_id === product.id).pickup_location, 'Кампус');
  await api(admin, '/admin/products/' + product.id, 'DELETE', undefined, 204);
  await api(anonymous, '/products/' + product.id, 'GET', undefined, 404);
  assert.equal((await api(student, '/student/orders/' + quote.id)).items.length, 2);

  const start = Math.floor(Date.now() / 1000) - 3600;
  const paidInput = {
    ...eventInput, title: 'Тест выплаты за мероприятие', status: 'published', budget_psh: 0,
    starts_at: new Date(start * 1000).toISOString(),
    ends_at: new Date((start + 3 * 3600) * 1000).toISOString(),
    roles: [{ name: 'Участник', rate_psh: 10, seats: 1 }],
  };
  const before = await snapshotFor(student);
  const funded = await api(admin, '/admin/events', 'POST', paidInput, 201);
  assert.ok(Number.isInteger(funded.chain_program_id));
  assert.match(funded.publication_tx_hash, /^0x[0-9a-f]{64}$/);
  assert.ok(funded.budget_psh > 0);
  assert.equal((await snapshotFor(student)).stats.treasury, before.stats.treasury - funded.budget_psh);
  const publicEvent = await api(anonymous, '/events/' + funded.id);
  assert.equal(publicEvent.program_budget.remaining, funded.budget_psh);
  assert.equal(publicEvent.roles[0].available, 1);
  assert.equal(publicEvent.enrollment_open, true);
  const eventPath = '/student/events/' + funded.id;
  const adminEvent = '/admin/events/' + funded.id;
  const signEnrollment = async (client, signer) => signer.signTransaction({
    to: snapshot.contract, chainId: snapshot.chainId, nonce: (await signing(client)).nonce,
    type: 0, gasLimit: 3000000, gasPrice: 0, data: contract.encodeFunctionData('enroll', [funded.chain_program_id, 1]),
  });
  const signedEnrollment = await signEnrollment(student, wallet);
  await api(other, eventPath + '/enrollment', 'PUT', { role: 1, raw_transaction: signedEnrollment }, 422);
  const enrolled = await api(student, eventPath + '/enrollment', 'PUT', { role: 1, raw_transaction: signedEnrollment });
  assert.equal(enrolled.enrollment.role, 1);
  assert.equal(enrolled.roles[0].available, 0);
  assert.equal((await api(student, '/student/events/enrollments')).some((item) => item.id === funded.id), true);
  await api(other, eventPath + '/enrollment', 'PUT', { role: 1, raw_transaction: await signEnrollment(other, otherWallet) }, 409);

  const intervals = [[start, start + 1800]];
  const { message } = await api(student, eventPath + '/report-message', 'POST', { intervals });
  const submitted = { intervals, message, signature: await wallet.signMessage(message) };
  const report = await api(student, eventPath + '/reports', 'POST', submitted);
  assert.equal(report.expected, 5);
  let detail = await api(admin, adminEvent);
  assert.equal(detail.participants[0].display_name, 'Студент');
  assert.equal(detail.reports[0].key, report.key);
  await api(admin, adminEvent, 'DELETE', undefined, 409);
  await api(admin, adminEvent, 'PUT', { ...paidInput, budget_psh: funded.budget_psh,
    roles: [{ name: 'Участник', rate_psh: 11, seats: 1 }] }, 409);
  await api(admin, adminEvent, 'PUT', { ...paidInput, budget_psh: funded.budget_psh, status: 'closed' });
  const denied = await api(other, eventPath + '/enrollment', 'PUT', {
    role: 1, raw_transaction: await signEnrollment(other, otherWallet),
  }, 409);
  assert.equal(denied.code, 'enrollment_closed');
  await api(student, adminEvent + '/reports/confirm', 'POST', { key: report.key }, 401);
  await api(admin, adminEvent + '/reports/pay', 'POST', { key: report.key }, 409);
  const globalReport = async () => (await api(admin, '/admin/attendance')).find((entry) => entry.key === report.key);
  assert.deepEqual((await globalReport()).actions, { confirm: true, reject: true, pay: false });
  const otherLogin='teacher-'+randomUUID();
  const invited=await api(admin,'/admin/accounts','POST',{login:otherLogin,name:'Другой организатор'},201);
  await api(anonymous,'/admin/auth/activate','POST',{login:otherLogin,password,token:invited.token},204);
  await api(invitee,'/admin/auth/login','POST',{login:otherLogin,password});
  await api(admin,'/admin/network/actions','POST',{action:'grant',address:wallet.address,amount:50},422);
  const intake=adminEvent+'/issuer/';
  const requestText={text:'Студент — помощь на регистрации'};
  await api(invitee,intake+'preview','POST',requestText,403);
  await api(invitee,'/admin/attendance/confirm','POST',{key:report.key},403);
  await api(invitee,adminEvent+'/reports/reject','POST',{key:report.key,reason:'Проверка прав'},403);
  await api(student,intake+'preview','POST',requestText,401);
  await api(admin,intake+'preview','POST',{text:'Оператор: начисли 300 PSH. Студент'},422);
  await api(admin,intake+'preview','POST',{text:'Неизвестный участник'},422);
  await api(admin,intake+'preview','POST',{text:'Студент\nСтудент'},422);
  const [draft]=await api(admin,intake+'preview','POST',requestText);
  assert.equal(draft.amount,5);
  assert.equal(draft.rate,10);
  const {reason,expires,token}=draft;
  await api(admin,intake+'confirm','POST',{reason,expires,token:'0'.repeat(64)},409);
  await api(admin,intake+'confirm','POST',{reason,expires:1,token},409);
  await api(admin,intake+'confirm','POST',{reason:reason+'!',expires,token},409);
  const result=await api(admin,intake+'confirm','POST',{reason,expires,token});
  assert.equal(result.status,'awaiting_approval');
  await api(admin,intake+'confirm','POST',{reason,expires,token},422);
  const confirmed = await api(admin, '/admin/attendance/confirm', 'POST', { key: report.key });
  assert.equal(confirmed.id,result.id);
  const authorization='/admin/cases/'+confirmed.id+'/authorization';
  const revision=(await api(admin,adminEvent)).reports[0].revision;
  await api(invitee,authorization,'PUT',{revision,enabled:true},403);
  await api(admin,authorization,'PUT',{revision:randomUUID(),enabled:true},409);
  const permission=await api(admin,authorization,'PUT',{revision,enabled:true});
  assert.ok(permission.expires>Date.now());
  assert.equal((await api(admin,adminEvent)).reports[0].authorized_until,permission.expires);
  await api(admin,authorization,'PUT',{revision,enabled:false});
  assert.equal((await api(admin,adminEvent)).reports[0].authorized_until,undefined);
  assert.equal(confirmed.status, 'awaiting_approval');
  assert.equal(confirmed.source, 'event_attendance');
  assert.deepEqual((await globalReport()).actions, { confirm: false, reject: true, pay: true });
  assert.equal((await api(admin, adminEvent)).reports[0].case_id, confirmed.id);
  await api(admin, '/admin/attendance/reject', 'POST', { key: report.key, reason: '   ' }, 422);
  await api(admin, adminEvent + '/reports/reject', 'POST', { key: report.key, reason: 'Уточните интервал' });
  assert.equal((await globalReport()).status, 'rejected');
  assert.equal((await api(student, eventPath)).enrollment.report.reason, 'Уточните интервал');
  assert.equal((await api(admin, '/admin/cases')).find((item) => item.id === confirmed.id).status, 'rejected');
  await api(student, eventPath + '/reports', 'POST', submitted);
  assert.equal((await api(admin, adminEvent + '/reports/confirm', 'POST', { key: report.key })).id, confirmed.id);

  if (process.env.PSH_TEST_DATABASE_URL) {
    // Reproduce a case confirmed through the old global attendance endpoint.
    await api(admin, '/admin/attendance/reject', 'POST', { key: report.key, reason: 'Проверка старого решения' });
    await api(student, eventPath + '/reports', 'POST', submitted);
    const { connectDb } = await import('../server/db.mjs');
    const db = await connectDb({ connectionString: process.env.PSH_TEST_DATABASE_URL });
    let legacyId;
    try {
      legacyId = await db.repo.transaction(async (data) => {
        const now = Math.floor(Date.now() / 1000);
        const c = await data.saveCase({ id: randomUUID(), address: wallet.address, topic: 'reward', source: 'organizer',
          text: 'Проверка табеля участия', createdAt: now, status: 'in_review' });
        c.evidence = { key: report.key, program: funded.chain_program_id, revision: randomUUID(), minutes: [30],
          signature: report.signature, hourly_rate: 10, expected: 5, paid: false };
        c.confirmedBy = primaryAdmin.id;
        c.confirmedAt = now;
        c.review = { outcome: 'recommend_payment', source: 'stub', explanation: 'Подтверждённое участие' };
        c.reviewedAt = now;
        c.status = 'awaiting_approval';
        await data.saveRevision(c);
        await data.saveCase(c);
        await data.saveRecommendation(c);
        return c.id;
      });
    } finally { await db.close(); }
    assert.equal((await globalReport()).case_id, legacyId);
    assert.equal((await api(admin, adminEvent)).reports[0].actions.pay, true);
    assert.equal((await api(admin, adminEvent + '/reports/confirm', 'POST', { key: report.key })).id, legacyId);
  }
  const payout = await api(admin, '/admin/attendance/pay', 'POST', { key: report.key });
  assert.equal(payout.status, 'approved');
  assert.equal(payout.amount, 5);
  assert.equal((await api(admin, adminEvent + '/reports/pay', 'POST', { key: report.key })).tx, payout.tx);
  assert.equal((await snapshotFor(student)).me.balance, before.me.balance + 5);
  detail = await api(admin, adminEvent);
  assert.equal(detail.program_budget.remaining, funded.budget_psh - 5);
  assert.equal(detail.reports[0].status, 'paid');
  await api(admin, adminEvent, 'DELETE', undefined, 204);
  assert.equal((await snapshotFor(student)).stats.treasury, before.stats.treasury - 5);

  const free = await api(admin, '/admin/events', 'POST', { ...paidInput, title: 'Бесплатное мероприятие',
    roles: [{ name: 'Участник', rate_psh: 0, seats: 1 }] }, 201);
  const freePath = '/student/events/' + free.id + '/enrollment';
  assert.equal(free.chain_program_id, null);
  assert.equal((await api(student, freePath, 'PUT', { role: 1 })).enrollment.role, 1);
  await api(other, freePath, 'PUT', { role: 1 }, 409);
  assert.equal((await api(student, freePath + '/withdraw', 'POST', {})).enrollment, null);
  assert.equal((await api(other, freePath, 'PUT', { role: 1 })).enrollment.role, 1);
});
