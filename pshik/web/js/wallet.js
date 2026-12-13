/* ==========================================================================
   «Пшик» · ключ студента на этом устройстве.
   Ключ хранится только в браузере в зашифрованном виде (keystore JSON, scrypt).
   Узел сети получает подписанные операции, но не сам ключ.
   Неотправленная операция сохраняется до подтверждения: после обрыва связи
   она отправляется повторно, а сеть не создаёт второго списания.
   ========================================================================== */
window.PSH = window.PSH || {};

PSH.wallet = (function () {
  const KEY = 'pshik-keystore';
  const ADDR = 'pshik-address';
  const PROFILE = 'pshik-profile';
  const PENDING = 'pshik-pending';
  const CHAIN_ID = 734903;
  let signer = null;
  let iface = null;
  let contract = null;

  function storage(k, v) {
    try {
      if (v === undefined) return localStorage.getItem(k);
      if (v === null) localStorage.removeItem(k);
      else localStorage.setItem(k, v);
    } catch (e) {
      return null;
    }
    return null;
  }

  function configure(abi, address) {
    iface = new ethers.Interface(abi);
    contract = address;
  }

  function address() {
    return storage(ADDR);
  }

  function has() {
    return !!storage(KEY) && !!storage(ADDR);
  }

  function profile() {
    try { return JSON.parse(storage(PROFILE) || 'null'); } catch (e) { return null; }
  }

  function setProfile(p) {
    storage(PROFILE, JSON.stringify({ name: p.name, group: p.group }));
  }

  async function encrypt(w, password, onProgress) {
    if (!password || password.length < 8) throw new Error('Пароль устройства — не короче 8 символов');
    return ethers.encryptKeystoreJson({ address: w.address, privateKey: w.privateKey }, password, {
      scrypt: { N: 1 << 15 },
      progressCallback: onProgress,
    });
  }

  async function prepare(password) {
    const wallet = ethers.Wallet.createRandom();
    const keystore = await encrypt(wallet, password);
    return {
      address: wallet.address, keystore,
      signMessage: message => wallet.signMessage(message),
      save() {
        storage(KEY, keystore);
        storage(ADDR, wallet.address);
        signer = wallet;
      }
    };
  }

  async function restore(json, password, onProgress) {
    let w;
    try {
      w = await ethers.Wallet.fromEncryptedJson(json, password, onProgress);
    } catch (e) {
      throw new Error('Файл ключа не подходит или пароль неверный');
    }
    storage(KEY, json);
    storage(ADDR, w.address);
    signer = w;
    return w.address;
  }

  async function unlock(password, onProgress) {
    const json = storage(KEY);
    if (!json) throw new Error('Ключ на этом устройстве не найден');
    try {
      signer = await ethers.Wallet.fromEncryptedJson(json, password, onProgress);
    } catch (e) {
      throw new Error('Неверный пароль устройства');
    }
    return signer.address;
  }

  function lock() {
    signer = null;
  }

  function unlocked() {
    return !!signer;
  }

  function need() {
    if (!signer) throw Object.assign(new Error('Кошелёк заблокирован — введите пароль устройства'), { code: 'locked' });
  }

  async function signMessage(message) {
    need();
    return signer.signMessage(message);
  }

  async function signCall(fn, args) {
    need();
    const nonce = await PSH.node.call('nonce', signer.address);
    const data = iface.encodeFunctionData(fn, args);
    return signer.signTransaction({ to: contract, data, nonce, gasLimit: 3000000, gasPrice: 0, chainId: CHAIN_ID, type: 0 });
  }

  /** Подписывает вызов контракта и отправляет в узел. Повтор той же подписи безопасен. */
  async function send(fn, args) {
    const raw = await signCall(fn, args);
    storage(PENDING, raw);
    try {
      const receipt = await PSH.node.call('submit', raw);
      storage(PENDING, null);
      return receipt;
    } catch (e) {
      if (e.code !== 'transport') storage(PENDING, null);
      throw e;
    }
  }

  /** Досылает операцию, ответ на которую не дошёл до страницы. */
  async function resumePending() {
    const raw = storage(PENDING);
    if (!raw) return null;
    try {
      const receipt = await PSH.node.call('submit', raw);
      storage(PENDING, null);
      return receipt;
    } catch (e) {
      if (e.code !== 'transport') storage(PENDING, null);
      throw e;
    }
  }

  function exportKeystore() {
    const json = storage(KEY);
    if (!json) throw new Error('Ключ на этом устройстве не найден');
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'pshik-wallet-' + address().slice(2, 10) + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  function forget() {
    [KEY, ADDR, PROFILE, PENDING].forEach((k) => storage(k, null));
    signer = null;
  }

  return { configure, address, has, profile, setProfile, prepare, restore, unlock, lock, unlocked, signMessage, signCall, send, resumePending, exportKeystore, forget };
})();
