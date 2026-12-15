/* ==========================================================================
   «Пшик» · логика узла учебной сети.
   Получает EIP-1193-совместимый request() (Ganache в Web Worker браузера или
   Ganache в Node для тестов), разворачивает LeafEconomy, исполняет роли
   совета, организатора, партнёра и двух студентов-соседей, принимает
   подписанные пользователем транзакции и собирает снимки состояния для UI.
   Ключ пользователя сюда не попадает: приходит только подписанная транзакция.
   ========================================================================== */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PSHNetwork = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CHAIN_ID = 734903;
  const FLOW = ['', 'grant', 'transfer', 'reward', 'order', 'order-refund', 'sale'];
  const KIND = { Mint: 0, Grant: 1, Admit: 2, Suspend: 3, Restore: 4 };
  const KIND_LABEL = ['Выпуск в казну', 'Выплата из казны', 'Допуск участника', 'Приостановка', 'Восстановление'];
  const ERRORS = {
    funds: 'Недостаточно доступных PSH',
    inactive: 'Адрес не допущен в сеть или приостановлен',
    repeat: 'Эта операция уже проведена — повтор не создаёт второго списания',
    stock: 'Товар закончился',
    discount: 'Недопустимая сумма скидки',
    seats: 'Свободных мест для этой роли нет',
    enrolled: 'Вы уже записаны на эту программу',
    closed: 'Приём по этому действию закрыт',
    auth: 'Нет полномочий для этого действия',
    state: 'Действие недоступно в текущем состоянии',
    args: 'Некорректные параметры операции',
    minimum: 'Меньше 30 минут участия — выплаты нет',
    budget: 'Бюджет программы исчерпан',
    cap: 'Превышен дневной лимит времени',
    days: 'Табель не совпадает с расписанием',
    treasury: 'В казне недостаточно свободных средств',
    voted: 'Этот член совета уже голосовал',
    deadline: 'Срок решения истёк',
    member: 'Адрес или участник уже привязан',
    stage: 'Операция уже обработана',
  };

  function explain(err) {
    const msg = String((err && (err.message || err)) || '');
    const m = /revert(?:ed)?:?\s+([a-z]+)\b/i.exec(msg) || /reason string '([a-z]+)'/i.exec(msg);
    if (m && ERRORS[m[1]]) return Object.assign(new Error(ERRORS[m[1]]), { code: m[1] });
    if (/nonce/i.test(msg)) return Object.assign(new Error('Операция уже отправлена или устарела. Обновите страницу.'), { code: 'nonce' });
    if (/invalid opcode|out of gas/i.test(msg)) return Object.assign(new Error('Сеть отклонила операцию'), { code: 'vm' });
    return Object.assign(new Error(msg || 'Сеть отклонила операцию'), { code: err && err.code ? String(err.code) : 'unknown' });
  }

  function create(o) {
    const { ethers, request, artifact, seed, attendance, mnemonic, store } = o;
    const now = o.now || (() => Date.now());
    const progress = o.progress || (() => {});
    const origin = o.origin || 'https://pshik.local';
    const iface = new ethers.Interface(artifact.abi);
    const hd = ethers.HDNodeWallet.fromPhrase(mnemonic, undefined, "m/44'/60'/0'/0");
    const keys = Array.from({ length: 8 }, (_, i) => hd.deriveChild(i));
    const council = keys.slice(0, 4);
    const organizer = keys[4];
    const partner = keys[5];
    const peers = keys.slice(6, 6 + seed.peers.length);
    const address = ethers.getCreateAddress({ from: council[0].address, nonce: 0 });
    const codeHash = ethers.keccak256(artifact.bytecode);
    const ZERO = ethers.ZeroHash;
    const rpc = (method, params) => request(method, params || []);
    const N = (x) => Number(x);
    const hex = (n) => '0x' + Number(n).toString(16);
    const lower = (a) => String(a || '').toLowerCase();
    const topic = (name) => iface.getEvent(name).topicHash;
    const pad = (addr) => ethers.zeroPadValue(addr, 32);

    const blockTimes = new Map();
    const challenges = new Map();
    let meta = null;
    let cache = { key: null, value: null };
    let labelMap = null;
    const managedPrograms = o.managedPrograms || (async () => []);
    const historyOrders = o.historyOrders || (async () => []);
    const getProgram = async (id) => seed.programs[id] || (await managedPrograms()).find((p) => p.id === id);
    const sessionsFor = (p) => p.sessions || attendance.schedule(p, meta.startDay);

    // ------------------------------------------------------------ базовые вызовы

    async function latest() {
      return rpc('eth_getBlockByNumber', ['latest', false]);
    }

    async function chainNow() {
      const b = await latest();
      return Math.max(Math.floor(now() / 1000), N(b.timestamp));
    }

    /** Следующий блок получит метку max(сейчас, предыдущий + 1, at). Требует miner.timestampIncrement = 1. */
    async function setNextTime(at) {
      const b = await latest();
      const target = Math.max(Math.floor(now() / 1000), N(b.timestamp) + 1, at || 0);
      await rpc('evm_setTime', [(target - 1) * 1000]);
      return target;
    }

    async function blockTime(n) {
      if (blockTimes.has(n)) return blockTimes.get(n);
      const b = await rpc('eth_getBlockByNumber', [hex(n), false]);
      const t = N(b.timestamp);
      blockTimes.set(n, t);
      return t;
    }

    async function read(fn, args, tag) {
      const data = iface.encodeFunctionData(fn, args || []);
      const out = await rpc('eth_call', [{ to: address, data }, tag || 'latest']);
      return iface.decodeFunctionResult(fn, out);
    }
    const one = async (fn, args, tag) => (await read(fn, args, tag))[0];

    async function logs(event, topics, from) {
      const list = await rpc('eth_getLogs', [{ fromBlock: hex(from || 0), toBlock: 'latest', address, topics: [topic(event)].concat(topics || []) }]);
      return list.map((l) => ({ log: l, ev: iface.parseLog(l), block: N(l.blockNumber), index: N(l.logIndex), tx: l.transactionHash }));
    }

    function receiptInfo(r) {
      return { hash: r.transactionHash, block: N(r.blockNumber), status: N(r.status), gasUsed: N(r.gasUsed) };
    }

    /** Принимает подписанную транзакцию: проверка сети, повтор без второго списания, предварительный прогон. */
    async function broadcast(raw, at) {
      let tx;
      try { tx = ethers.Transaction.from(raw); } catch (e) { throw new Error('Не удалось прочитать подписанную операцию'); }
      if (Number(tx.chainId) !== CHAIN_ID) throw new Error('Операция подписана для другой сети');
      if (tx.to && lower(tx.to) !== lower(address)) throw new Error('Неизвестный получатель операции');
      if (tx.value > 0n) throw new Error('Перевод нативной валюты запрещён');
      const known = await rpc('eth_getTransactionReceipt', [tx.hash]);
      if (known) return Object.assign(receiptInfo(known), { repeated: true });
      if (tx.to && tx.data.startsWith(iface.getFunction('order').selector)) {
        const [item] = iface.decodeFunctionData('order', tx.data);
        if (seed.items[Number(item)]?.unlimited && (await read('items',[item])).stock === 0n) {
          await exec(partner,'restock',[item,1000]);
        }
      }
      if (at) {
        // Перемотка времени оператором: метка следующего блока задана явно, предпроверку
        // пропускаем — eth_call в Ganache исполняется с меткой времени последнего блока.
        await setNextTime(at);
      } else {
        const b = await latest();
        const target = Math.max(Math.floor(now() / 1000), N(b.timestamp) + 1);
        // Сеть простаивала: «такт сети» — пустой блок со свежим временем, чтобы
        // предпроверка видела те же сроки, что и настоящее исполнение.
        if (tx.to && target - N(b.timestamp) > 60) await rpc('evm_mine', [{ timestamp: target - 1 }]);
        await setNextTime();
        // Точная предпроверка: отказ не попадает в цепочку и не тратит nonce.
        if (tx.to) await preflight(tx);
      }
      let hash;
      try { hash = await rpc('eth_sendRawTransaction', [raw]); } catch (e) { throw explain(e); }
      const r = await rpc('eth_getTransactionReceipt', [hash]);
      if (!r) throw new Error('Сеть не вернула квитанцию');
      cache.key = null;
      if (N(r.status) !== 1) {
        // Причина отказа: тот же вызов на блоке сбоя (то же время и то же состояние).
        if (tx.to) await preflight(tx);
        throw explain(new Error('revert state'));
      }
      return receiptInfo(r);
    }

    async function preflight(tx) {
      try {
        await rpc('eth_call', [{ from: tx.from, to: tx.to, data: tx.data, gas: hex(3000000) }, 'latest']);
      } catch (e) { throw explain(e); }
    }

    async function signCall(wallet, fn, args) {
      const data = iface.encodeFunctionData(fn, args || []);
      const nonce = N(await rpc('eth_getTransactionCount', [wallet.address, 'latest']));
      return wallet.signTransaction({ to: address, data, nonce, gasLimit: 3000000, gasPrice: 0, chainId: CHAIN_ID, type: 0 });
    }

    async function exec(wallet, fn, args, at) {
      return broadcast(await signCall(wallet, fn, args), at);
    }

    /** Решение совета 3 из 4: предложение (голос автора) и два одобрения разных членов. */
    async function decide(kind, who, person, amount, label, step) {
      const deadline = (await chainNow()) + 86400;
      const id = N((await read('counts'))[3]);
      const say = (n) => progress({ text: `${label} · голос ${n} из 3`, step: step && step.next() });
      await exec(council[0], 'propose', [kind, who, person, amount, deadline]);
      say(1);
      await exec(council[1], 'approve', [id]);
      say(2);
      await exec(council[2], 'approve', [id]);
      say(3);
      return id;
    }

    // ------------------------------------------------------------ метаданные и подписи

    async function loadMeta() {
      meta = (await store.get('meta')) || null;
      return meta;
    }

    async function labels() {
      if (labelMap) return labelMap;
      const map = new Map();
      council.forEach((w, i) => map.set(lower(w.address), seed.council[i]));
      map.set(lower(organizer.address), seed.organizerName);
      map.set(lower(partner.address), seed.partnerName);
      peers.forEach((w, i) => map.set(lower(w.address), seed.peers[i].name));
      map.set(lower(address), 'Контракт LeafEconomy');
      for (const k of await store.keys('profile:')) {
        const p = await store.get(k);
        if (p) map.set(k.slice(8), p.name);
      }
      labelMap = map;
      return map;
    }

    function shortAddr(a) {
      return a ? a.slice(0, 6) + '…' + a.slice(-4) : '—';
    }

    // ------------------------------------------------------------ развёртывание

    async function ensureSetup() {
      if (!meta) await loadMeta();
      if (!meta) {
        const t = await chainNow();
        meta = { startDay: attendance.dayStart(t), createdAt: t, codeHash, contract: address };
        await store.set('meta', meta);
      }
      if (meta.codeHash !== codeHash) throw Object.assign(new Error('Контракт обновился — нужна новая учебная сеть'), { code: 'upgrade' });
      if (meta.contract && lower(meta.contract) !== lower(address)) throw new Error('Адрес контракта не совпадает с сохранённой сетью');
      const total = 1 + 3 + seed.programs.length + seed.items.length + seed.peers.length * 6;
      let done = 0;
      const step = { next: () => ({ done: ++done, total }) };
      const say = (text) => progress({ text, step: step.next() });

      const code = await rpc('eth_getCode', [address, 'latest']);
      if (code === '0x') {
        const nonce = N(await rpc('eth_getTransactionCount', [council[0].address, 'latest']));
        if (nonce !== 0) throw Object.assign(new Error('Цепочка повреждена: адрес контракта занят'), { code: 'corrupt' });
        const args = iface.encodeDeploy([council.map((w) => w.address), organizer.address, partner.address]);
        const raw = await council[0].signTransaction({ data: artifact.bytecode + args.slice(2), nonce: 0, gasLimit: 8000000, gasPrice: 0, chainId: CHAIN_ID, type: 0 });
        await broadcast(raw);
        say('Контракт LeafEconomy развёрнут');
      } else done += 1;

      if (N(await one('supply')) === 0) await decide(KIND.Mint, ethers.ZeroAddress, ZERO, seed.mint, `Совет выпускает ${seed.mint} PSH в казну`, step);
      else done += 3;

      let counts = (await read('counts')).map(N);
      for (let i = counts[1]; i < seed.programs.length; i++) {
        const p = seed.programs[i];
        await exec(organizer, 'publish', [p.rate, p.seats, p.days.length, attendance.dayCap(p)]);
        say(`Опубликована программа «${p.short}» · бюджет ${attendance.budget(p)} PSH`);
      }
      done += Math.min(counts[1], seed.programs.length);
      for (let i = counts[2]; i < seed.items.length; i++) {
        const it = seed.items[i];
        await exec(partner, 'list', [it.price, it.stock, it.check, it.sector]);
        say(`В каталоге: ${it.title}`);
      }
      done += Math.min(counts[2], seed.items.length);

      for (let i = 0; i < peers.length; i++) {
        const w = peers[i];
        const info = seed.peers[i];
        if (!(await one('active', [w.address]))) {
          await decide(KIND.Admit, w.address, ethers.hexlify(ethers.randomBytes(32)), 0, `Допуск: ${info.name}`, step);
        } else done += 3;
        const granted = await logs('Flow', [pad(w.address), ethers.zeroPadValue('0x01', 32)]);
        if (!granted.length) await decide(KIND.Grant, w.address, ZERO, info.grant, `Казна → ${info.short} ${info.grant} PSH`, step);
        else done += 3;
      }

      progress({ text: 'Учебная сеть готова', step: { done: total, total } });
      return status();
    }

    async function ensureShopPartner() {
      if (await one('memberId', [partner.address]) !== ZERO) return;
      await decide(KIND.Admit, partner.address, ethers.id('pshik:shop-partner:' + partner.address), 0, 'Допуск получателя оплаты магазина');
    }

    async function status() {
      const b = await latest();
      return {
        chainId: CHAIN_ID,
        contract: address,
        codeHash,
        block: N(b.number),
        blockHash: b.hash,
        time: N(b.timestamp),
        startDay: meta ? meta.startDay : null,
        roles: {
          council: council.map((w) => w.address),
          organizer: organizer.address,
          partner: partner.address,
          peers: peers.map((w) => w.address),
        },
      };
    }

    // ------------------------------------------------------------ допуск пользователя

    async function challenge(addr) {
      const a = ethers.getAddress(addr);
      const nonce = ethers.hexlify(ethers.randomBytes(16)).slice(2);
      const exp = (await chainNow()) + 300;
      const message = [
        'Вход в учебную сеть «Пшик»',
        `Сайт: ${origin}`,
        `Адрес: ${a}`,
        `Сеть: ${CHAIN_ID}`,
        `Контракт: ${address}`,
        `Одноразовый код: ${nonce}`,
        `Действует до: ${new Date(exp * 1000).toISOString()}`,
      ].join('\n');
      if (store.setChallenge) await store.setChallenge(a, { message, exp });
      else challenges.set(lower(a), { message, exp });
      return { message };
    }

    async function join(p) {
      const a = ethers.getAddress(p.address);
      const ch = store.takeChallenge ? await store.takeChallenge(a) : challenges.get(lower(a));
      if (!store.takeChallenge) challenges.delete(lower(a));
      if (!ch || ch.exp < (await chainNow())) throw new Error('Запрос подписи устарел — повторите вход');
      if (lower(ethers.verifyMessage(ch.message, p.signature)) !== lower(a)) throw new Error('Подпись не прошла проверку');
      const name = String(p.name || '').trim().replace(/\s+/g, ' ').slice(0, 60) || 'Участник';
      const group = String(p.group || '').trim().slice(0, 24);
      const key = 'profile:' + lower(a);
      const existing = await store.get(key);
      let memberId = await one('memberId', [a]);
      const total = seed.welcome > 0 ? 6 : 3;
      let done = 0;
      const step = { next: () => ({ done: ++done, total }) };
      if (memberId === ZERO) {
        memberId = ethers.hexlify(ethers.randomBytes(32));
        await decide(KIND.Admit, a, memberId, 0, 'Совет рассматривает допуск', step);
      } else done += 3;
      if (seed.welcome > 0) {
        const granted = await logs('Flow', [pad(a), ethers.zeroPadValue('0x01', 32)]);
        if (!granted.length) await decide(KIND.Grant, a, ZERO, seed.welcome, `Казна: приветственные ${seed.welcome} PSH`, step);
      }
      const profile = { name, group: group || (existing && existing.group) || '', memberId, joinedAt: (existing && existing.joinedAt) || (await chainNow()) };
      await store.set(key, profile);
      labelMap = null;
      cache.key = null;
      return { memberId, profile };
    }

    // ------------------------------------------------------------ табели и обращения

    async function report(p) {
      const a = ethers.getAddress(p.address);
      const program = N(p.program);
      const definition = await getProgram(program);
      if (!definition) throw new Error('Программа не найдена');
      if (definition.acceptsReports === false) throw new Error('Приём табелей закрыт');
      const intervals = (p.intervals || []).map((v) => [N(v[0]), N(v[1])]);
      const expected = reportMessage(a, program, intervals);
      if (p.message !== expected) throw new Error('Текст табеля не совпадает с подписью');
      if (lower(ethers.verifyMessage(expected, p.signature)) !== lower(a)) throw new Error('Подпись табеля не прошла проверку');
      const m = await one('memberId', [a]);
      if (m === ZERO || !(await one('active', [a]))) throw new Error(ERRORS.inactive);
      const role = N(await one('roleOf', [program, m]));
      if (!role) throw new Error('Сначала запишитесь на программу');
      if (await one('paid', [program, m])) throw new Error('Выплата по этой программе уже проведена');
      const sessions = sessionsFor(definition);
      const submittedAt = await chainNow();
      if (definition.sessions && intervals.some(([, end]) => end > Math.floor(now() / 1000))) {
        throw new Error('Табель может содержать только прошедшее время');
      }
      const norm = attendance.normalize(intervals, sessions);
      const amount = attendance.payout(norm.total, definition.rate[role]);
      if (definition.sessions && !amount) throw new Error('Для начисления нужен оплачиваемый интервал в расписании');
      const key = `report:${program}:${m}`;
      const r = {
        key, program, member: m, address: a, role, intervals, signature: p.signature,
        perSession: norm.perSession, seconds: norm.total,
        expected: amount,
        submittedAt, status: 'pending',
      };
      await store.set(key, r);
      cache.key = null;
      return r;
    }

    function reportMessage(a, program, intervals) {
      return ['Табель «Пшик»', `Программа: ${program}`, `Адрес: ${a}`, `Интервалы: ${JSON.stringify(intervals)}`].join('\n');
    }

    async function settleReport(key, persist = true) {
      const r = await store.get(key);
      if (!r) throw new Error('Табель не найден');
      if (r.status !== 'pending') throw new Error('Табель уже обработан');
      const p = await getProgram(r.program);
      if (!p) throw new Error('Программа не найдена');
      const sessions = sessionsFor(p);
      const others = [];
      const reports = store.listReports ? await store.listReports(r.member) :
        await Promise.all((await store.keys('report:')).map((k) => store.get(k)));
      for (const x of reports) {
        if (x && x.key !== key && x.member === r.member && x.status === 'paid') others.push(...x.intervals);
      }
      let norm;
      try { norm = attendance.normalize(r.intervals, sessions, others); } catch (e) {
        r.status = 'review';
        r.reason = e.message;
        if (persist) await store.set(key, r);
        cache.key = null;
        return r;
      }
      const amount = attendance.payout(norm.total, p.rate[r.role]);
      if (!amount) {
        r.status = 'rejected';
        r.reason = ERRORS.minimum;
        if (persist) await store.set(key, r);
        cache.key = null;
        return r;
      }
      const evidence = ethers.keccak256(ethers.toUtf8Bytes(JSON.stringify({ v: 2, program: r.program, member: r.member, intervals: r.intervals, perSession: norm.perSession })));
      const receipt = await exec(organizer, 'settle', [r.program, r.member, norm.perSession, evidence]);
      Object.assign(r, { status: 'paid', perSession: norm.perSession, seconds: norm.total, amount, evidence, tx: receipt.hash, block: receipt.block, confirmedAt: await blockTime(receipt.block) });
      if (persist) await store.set(key, r);
      cache.key = null;
      return r;
    }

    async function rejectReport(key, reason) {
      const r = await store.get(key);
      if (!r || r.status !== 'pending') throw new Error('Табель уже обработан');
      r.status = 'rejected';
      r.reason = String(reason || 'Отклонено организатором').slice(0, 200);
      await store.set(key, r);
      cache.key = null;
      return r;
    }

    async function appeal(p) {
      const a = ethers.getAddress(p.address);
      const id = 'S-' + String(1000 + (await store.keys('appeal:')).length + 1);
      const item = { id, address: a, topic: String(p.topic || '').slice(0, 60), text: String(p.text || '').slice(0, 1000), ref: String(p.ref || '').slice(0, 120), createdAt: await chainNow(), status: 'open' };
      if (!item.text.trim()) throw new Error('Опишите ситуацию');
      if (item.topic === 'reward') {
        const program = Number(p.program);
        if (p.program == null || p.program === '' || !Number.isInteger(program) || !await getProgram(program)) throw new Error('Выберите мероприятие');
        item.program = program;
        item.status = 'waiting_organizer';
        item.answer = 'Обращение направлено организатору для проверки посещения.';
      }
      await store.set('appeal:' + id, item);
      return item;
    }

    async function appealFacts(id) {
      const item = await store.get('appeal:' + id);
      if (!item || item.topic !== 'reward') throw new Error('Обращение не найдено');
      const member = await one('memberId', [item.address]);
      const paid = member !== ZERO && await one('paid', [item.program, member]);
      const report = member !== ZERO ? await store.get(`report:${item.program}:${member}`) : null;
      return { paid: !!paid, confirmed_minutes: [], hourly_rate: report ? (await getProgram(item.program))?.rate[report.role] ?? null : null, reportKey: report?.key || null, reportStatus: report?.status || null };
    }

    async function appealReview(id, result) {
      const item = await store.get('appeal:' + id);
      if (!item || item.topic !== 'reward') throw new Error('Обращение не найдено');
      const facts = await appealFacts(id);
      if (facts.paid) {
        item.status = 'resolved';
        item.answer = 'Выплата за это мероприятие уже проведена. Повторное начисление невозможно.';
      } else {
        item.status = 'waiting_organizer';
        item.answer = 'Посещение требует подтверждения организатора. ' + (result?.explanation || '');
      }
      item.review = result || null;
      await store.set('appeal:' + id, item);
      return item;
    }

    async function resolveAppeal(p) {
      const item = await store.get('appeal:' + String(p.id));
      if (!item || item.topic !== 'reward' || item.status !== 'waiting_organizer') throw new Error('Обращение уже обработано или не найдено');
      if (!p.confirm) {
        const reason = String(p.reason || '').trim().slice(0, 200);
        if (!reason) throw new Error('Укажите причину отказа');
        item.status = 'rejected'; item.answer = 'Организатор не подтвердил посещение: ' + reason;
      } else {
        const facts = await appealFacts(item.id);
        if (facts.paid) { item.status = 'resolved'; item.answer = 'Выплата уже проведена.'; }
        else {
          if (!facts.reportKey || facts.reportStatus !== 'pending') throw new Error('Нет ожидающего табеля: студенту необходимо отправить табель со страницы мероприятия');
          const result = await settleReport(facts.reportKey);
          if (result.status !== 'paid') { item.answer = 'Выплата не проведена: ' + (result.reason || 'требуется проверка'); }
          else { item.status = 'resolved'; item.answer = `Организатор подтвердил табель. Начислено ${result.amount} PSH, блок ${result.block}.`; item.tx = result.tx; }
        }
      }
      await store.set('appeal:' + item.id, item);
      return item;
    }

    async function appeals(addr) {
      if (store.listCases) return store.listCases({ wallet: addr });
      const out = [];
      for (const k of await store.keys('appeal:')) {
        const x = await store.get(k);
        if (x && (!addr || lower(x.address) === lower(addr))) out.push(x);
      }
      return out.sort((a, b) => b.createdAt - a.createdAt);
    }

    // ------------------------------------------------------------ снимки состояния

    async function snapshot(addr) {
      const block = N(await rpc('eth_blockNumber'));
      const me = addr ? ethers.getAddress(addr) : null;
      const key = block + ':' + lower(me);
      if (cache.key === key) return cache.value;
      const value = await build(me, block);
      cache = { key, value };
      return value;
    }


    async function build(me, block) {
      const tag = hex(block);
      const b = await rpc('eth_getBlockByNumber', [tag, false]);
      const names = await labels();
      const stat = async (fn) => N(await one(fn, [], tag));
      const stats = {
        supply: await stat('supply'), treasury: await stat('treasury'), fund: await stat('fund'),
        reserved: await stat('reserved'), circulating: await stat('circulating'),
        discountBudget: await stat('discountBudget'), audit: await one('audit', [], tag),
      };
      const programsRaw = (await read('allPrograms', [], tag))[0];
      const itemsRaw = (await read('allItems', [], tag))[0];
      const ordersRaw = (await read('allOrders', [], tag))[0];

      let my = null;
      let memberId = ZERO;
      if (me) {
        memberId = await one('memberId', [me], tag);
        const profile = await store.get('profile:' + lower(me));
        my = {
          address: me, memberId, active: await one('active', [me], tag), balance: N(await one('balance', [me], tag)),
          held: N(await one('holdOf', [me], tag)), earned: memberId === ZERO ? 0 : N(await one('earned', [memberId], tag)),
          profile: profile || null, joined: memberId !== ZERO,
        };
      }
      let roles = [];
      let paidFlags = [];
      if (my && my.joined) {
        const e = await read('enrollment', [memberId], tag);
        roles = e[0].map(N);
        paidFlags = e[1].map(Boolean);
      }

      const programs = [];
      const managed = new Map((await managedPrograms()).map((program) => [program.id, program]));
      for (let i = 0; i < programsRaw.length; i++) {
        const p = programsRaw[i];
        const s = seed.programs[i] || managed.get(i) || { days: [] };
        programs.push({
          id: i, key: s.key, title: s.title, rate: p.rate.map(N), seats: p.seats.map(N), dayCount: N(p.dayCount), dayCap: N(p.dayCap),
          budget: N(p.budget), left: N(p.left), open: p.open,
          sessions: meta ? sessionsFor(s) : [],
          my: my && my.joined ? { role: roles[i] || 0, paid: !!paidFlags[i], report: await store.get(`report:${i}:${memberId}`) } : null,
        });
      }

      const items = itemsRaw.map((it, i) => ({ id: i, key: seed.items[i] && seed.items[i].key, price: N(it.price), stock: N(it.stock), check: N(it.check), sector: N(it.sector) }));

      const peersOut = [];
      for (let i = 0; i < peers.length; i++) {
        peersOut.push({ address: peers[i].address, name: seed.peers[i].name, short: seed.peers[i].short, group: seed.peers[i].group, active: await one('active', [peers[i].address], tag) });
      }

      const value = {
        block, time: N(b.timestamp), blockHash: b.hash, chainId: CHAIN_ID, contract: address, codeHash,
        startDay: meta && meta.startDay, stats, programs, items, peers: peersOut, me: my,
        orders: [], history: [], rewards: [],
      };
      if (!me) return value;

      // Заказы пользователя и их отметки времени.
      const purchases = await logs('Purchase', [null, pad(me)]);
      const resolved = await logs('Resolved');
      value.orders = ordersRaw
        .map((x, id) => ({ x, id }))
        .filter(({ x }) => lower(x.buyer) === lower(me))
        .map(({ x, id }) => ({ id, item: N(x.item), amount: N(x.amount), rubKop: N(x.rubKop), stage: N(x.stage), expiry: N(x.expiry) }));
      for (const o of value.orders) {
        const p = purchases.find((x) => N(x.ev.args.id) === o.id);
        const r = resolved.find((x) => N(x.ev.args.id) === o.id);
        o.created = p ? await blockTime(p.block) : null;
        o.createdTx = p ? p.tx : null;
        o.resolvedAt = r ? await blockTime(r.block) : null;
        o.resolvedTx = r ? r.tx : null;
        o.code = `PSH-${o.id + 1}-${ethers.keccak256(ethers.toUtf8Bytes(address + ':' + o.id)).slice(2, 6).toUpperCase()}`;
      }
      value.orders.sort((a, b) => b.id - a.id);

      // Начисления за программы.
      if (my.joined) {
        for (const x of await logs('Reward', [memberId])) {
          value.rewards.push({ program: N(x.ev.args.program), seconds: N(x.ev.args.secondsPaid), amount: N(x.ev.args.amount), evidence: x.ev.args.evidence, tx: x.tx, block: x.block, time: await blockTime(x.block) });
        }
      }

      // Журнал движений по адресу (событие Flow).
      const flows = await logs('Flow', [pad(me)]);
      const payments = flows.filter(({ ev }) => N(ev.args.kind) === 2 && ev.args.delta < 0n).map((entry) => entry.tx);
      const ordersByHash = new Map((await historyOrders(payments, lower(me))).map((order) => [order.payment_tx_hash, order]));
      for (const x of flows) {
        const kind = FLOW[N(x.ev.args.kind)] || 'other';
        const ref = x.ev.args.ref;
        const entry = { id: x.tx + ':' + x.index, tx: x.tx, block: x.block, index: x.index, time: await blockTime(x.block), kind, delta: N(x.ev.args.delta), ref: N(ref <= BigInt(Number.MAX_SAFE_INTEGER) ? ref : 0) };
        if (kind === 'transfer') {
          const cp = ethers.getAddress(ethers.zeroPadValue(ethers.toBeHex(ref), 20));
          entry.counterparty = cp;
          entry.counterpartyName = names.get(lower(cp)) || shortAddr(cp);
          entry.ref = 0;
          const order = ordersByHash.get(entry.tx);
          if (order && entry.delta < 0 && entry.delta === -Number(order.total_psh) && cp === partner.address) {
            entry.kind = 'order-payment';
            entry.orderId = order.id;
          }
        }
        value.history.push(entry);
      }
      value.history.sort((a, b) => b.block - a.block || b.index - a.index);
      return value;
    }

    // ------------------------------------------------------------ кабинет операторов

    async function operatorView() {
      const names = await labels();
      const storedReports = store.listReports ? await store.listReports() :
        await Promise.all((await store.keys('report:')).map((k) => store.get(k)));
      const reports = storedReports.filter(Boolean).map((r) => ({ name: names.get(lower(r.address)) || shortAddr(r.address), ...r }));
      reports.sort((a, b) => b.submittedAt - a.submittedAt);
      const ordersRaw = (await read('allOrders'))[0];
      const orders = ordersRaw.map((x, id) => ({ id, buyer: x.buyer, buyerName: names.get(lower(x.buyer)) || shortAddr(x.buyer), item: N(x.item), amount: N(x.amount), rubKop: N(x.rubKop), stage: N(x.stage) })).reverse();
      const proposals = (await read('allProposals'))[0].map((p, id) => ({
        id, kind: N(p.kind), kindLabel: KIND_LABEL[N(p.kind)], who: p.who,
        whoName: p.who === ethers.ZeroAddress ? 'Казна' : names.get(lower(p.who)) || shortAddr(p.who),
        amount: N(p.amount), votes: N(p.votes), executed: p.executed, deadline: N(p.deadline),
      })).reverse();
      const members = [];
      const addrs = peers.map((w) => w.address);
      for (const k of await store.keys('profile:')) addrs.push(ethers.getAddress(k.slice(8)));
      for (const a of addrs) {
        members.push({ address: a, name: names.get(lower(a)) || shortAddr(a), active: await one('active', [a]), balance: N(await one('balance', [a])), held: N(await one('holdOf', [a])), joined: (await one('memberId', [a])) !== ZERO });
      }
      const partnerBalance = N(await one('balance', [partner.address]));
      return { reports, orders, proposals, members, partnerBalance, appeals: await appeals(), time: await chainNow() };
    }

    async function operator(action, p) {
      p = p || {};
      const id = N(p.id);
      switch (action) {
        case 'resolveAppeal': return resolveAppeal(p);
        case 'settle': return settleReport(String(p.key), p.persist !== false);
        case 'reject': return rejectReport(String(p.key), p.reason);
        case 'closeProgram': return exec(organizer, 'closeProgram', [id]);
        case 'issue': return exec(partner, 'resolve', [id, true]);
        case 'refund': return exec(partner, 'resolve', [id, false]);
        case 'restock': return exec(partner, 'restock', [id, Math.max(0, Math.min(1000, N(p.stock) | 0))]);
        case 'mint': return { proposal: await decide(KIND.Mint, ethers.ZeroAddress, ZERO, positive(p.amount), 'Выпуск в казну') };
        case 'grant': return { proposal: await decide(KIND.Grant, ethers.getAddress(p.address), ZERO, positive(p.amount), 'Выплата из казны') };
        case 'suspend': return { proposal: await decide(KIND.Suspend, ethers.getAddress(p.address), ZERO, 0, 'Приостановка участника') };
        case 'restore': return { proposal: await decide(KIND.Restore, ethers.getAddress(p.address), ZERO, 0, 'Восстановление участника') };
        case 'peerTransfer': return exec(peers[N(p.peer) ? 1 : 0], 'transfer', [ethers.getAddress(p.to), positive(p.amount), ethers.hexlify(ethers.randomBytes(32))]);
        default: throw new Error('Неизвестное действие оператора');
      }
    }

    function positive(x) {
      const n = Number(x);
      if (!Number.isSafeInteger(n) || n <= 0) throw new Error('Сумма должна быть целым положительным числом');
      return n;
    }

    // ------------------------------------------------------------ обозреватель

    function summarize(parsed, names) {
      const parts = parsed.fragment.inputs.map((input, i) => {
        const v = parsed.args[i];
        if (input.type === 'address') return names.get(lower(v)) || shortAddr(v);
        if (input.type === 'bytes32') return String(v).slice(0, 10) + '…';
        if (Array.isArray(v) || (v && typeof v === 'object' && typeof v.length === 'number')) return '[' + Array.from(v).map((z) => String(z)).join(', ') + ']';
        return String(v);
      });
      return parts.join(', ');
    }

    async function explorer(q) {
      q = q || {};
      const names = await labels();
      const head = N(await rpc('eth_blockNumber'));
      const from = q.before != null ? Math.min(N(q.before), head) : head;
      const limit = Math.min(50, Math.max(1, N(q.limit) || 15));
      const blocks = [];
      for (let n = from; n >= 0 && blocks.length < limit; n--) {
        const b = await rpc('eth_getBlockByNumber', [hex(n), true]);
        const txs = [];
        for (const t of b.transactions) {
          const r = await rpc('eth_getTransactionReceipt', [t.hash]);
          let method = t.to ? 'вызов' : 'развёртывание контракта';
          let args = '';
          if (t.to) {
            try {
              const parsed = iface.parseTransaction({ data: t.input });
              method = parsed.name;
              args = summarize(parsed, names);
            } catch (e) { /* неизвестный вызов */ }
          }
          txs.push({ hash: t.hash, from: t.from, fromName: names.get(lower(t.from)) || shortAddr(t.from), to: t.to, method, args, status: N(r.status), gasUsed: N(r.gasUsed), logs: r.logs.length, nonce: N(t.nonce) });
        }
        blocks.push({ number: n, hash: b.hash, parentHash: b.parentHash, time: N(b.timestamp), txs });
      }
      return { head, blocks, contract: address, chainId: CHAIN_ID, codeHash };
    }

    async function financialWindow(before) {
      const head = N(await rpc('eth_blockNumber'));
      const last = Math.min(before ?? head, head);
      const first = Math.max(0, last - 255);
      const eventNames = ['Flow', 'ProgramPublished', 'ProgramClosed', 'Decision'];
      const raw = await rpc('eth_getLogs', [{
        address, fromBlock: hex(first), toBlock: hex(last), topics: [eventNames.map(topic)],
      }]);
      const entries = new Map();
      for (const log of raw) {
        const { name, args } = iface.parseLog(log);
        const hash = log.transactionHash;
        const entry = entries.get(hash) || { hash, block: N(log.blockNumber), index: 0, movements: [] };
        entry.index = Math.max(entry.index, N(log.logIndex));
        if (name === 'Flow') {
          const delta = N(args.delta);
          if (!delta) continue;
          const kind = FLOW[N(args.kind)] || 'other';
          entry.movements.push({ address: args.account, delta });
          entry.kind = kind;
          if (kind !== 'transfer') entry.reference = N(args.ref);
        } else if (name === 'ProgramPublished' || name === 'ProgramClosed') {
          entry.amount = N(name === 'ProgramPublished' ? args.budget : args.returned);
          if (!entry.amount) continue;
          entry.kind = name === 'ProgramPublished' ? 'program-reserve' : 'program-release';
          entry.reference = N(args.id);
        } else {
          if (!args.executed) continue;
          const proposal = await read('proposals', [args.id]);
          if (N(proposal.kind) !== KIND.Mint) continue;
          entry.kind = 'mint';
          entry.amount = N(proposal.amount);
          entry.reference = N(args.id);
        }
        entries.set(hash, entry);
      }
      const names = await labels();
      for (const entry of entries.values()) {
        const credit = entry.movements.reduce((sum, movement) => sum + Math.max(0, movement.delta), 0);
        entry.amount ??= credit || entry.movements.reduce((sum, movement) => sum - movement.delta, 0);
        entry.time = await blockTime(entry.block);
        for (const movement of entry.movements) movement.name = names.get(lower(movement.address)) || shortAddr(movement.address);
      }
      return { entries: [...entries.values()].sort((a, b) => b.block - a.block || b.index - a.index), older: first > 0 ? first - 1 : null };
    }

    return {
      address, codeHash, chainId: CHAIN_ID, roles: { council, organizer, partner, peers },
      loadMeta, ensureSetup, ensureShopPartner, status, challenge, join, broadcast, report, reportMessage,
      checkTransaction: preflight,
      getProgram,
      invalidateSnapshot: () => { cache.key = null; },
      signOrganizerCall: (fn, args) => signCall(organizer, fn, args),
      programPublication: async (hash) => {
        const receipt = await rpc('eth_getTransactionReceipt', [hash]);
        const entry = receipt?.logs.find((log) => lower(log.address) === lower(address) && log.topics[0] === topic('ProgramPublished'));
        if (!entry || N(receipt.status) !== 1) return null;
        const { id, budget } = iface.parseLog(entry).args;
        return { id: N(id), budget: N(budget) };
      },
      programState: async (id, wallet) => {
        const program = await one('program', [id]);
        const state = { seats: program.seats.map(N), budget: N(program.budget), left: N(program.left), open: program.open };
        if (!wallet) return state;
        const member = await one('memberId', [wallet]);
        return { ...state, member, role: N(await one('roleOf', [id, member])), paid: Boolean(await one('paid', [id, member])) };
      },
      programParticipants: async (id) => {
        const tag = await rpc('eth_blockNumber');
        const enrollments = await logs('Enrolled', [ethers.toBeHex(id, 32)]);
        const members = [...new Set(enrollments.map(({ ev }) => ev.args.person))];
        const participants = [];
        for (const member of members) {
          const role = N(await one('roleOf', [id, member], tag));
          if (role) participants.push({
            member, role,
            address: await one('wallet', [member], tag),
            paid: Boolean(await one('paid', [id, member], tag)),
          });
        }
        return participants;
      },
      transactionReceipt: async (hash) => {
        const receipt = await rpc('eth_getTransactionReceipt', [hash]);
        return receipt && receiptInfo(receipt);
      },
      appeal, appeals, appealFacts, appealReview, snapshot, operatorView, operator, explorer, financialWindow, chainNow,
      nonce: async (a) => N(await rpc('eth_getTransactionCount', [ethers.getAddress(a), 'latest'])),
      abi: artifact.abi,
    };
  }

  return { create, explain, CHAIN_ID, FLOW, KIND, ERRORS };
});
