import { Wallet, encryptKeystoreJson, getAddress, type TransactionRequest } from "ethers";

type Signer = Awaited<ReturnType<typeof Wallet.fromEncryptedJson>>;
export type Prepared = { signer: Signer; keystore: string };
let active: Signer | null = null;

export async function proof(login: string, password: string) {
  const encode = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encode.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({
    name: "PBKDF2", hash: "SHA-256", iterations: 210000,
    salt: encode.encode("pshik-local-login-v1/" + login.toLowerCase()),
  }, key, 256);
  return Array.from(new Uint8Array(bits), b => b.toString(16).padStart(2, "0")).join("");
}

export async function create(password: string): Promise<Prepared> {
  if (password.length < 8) throw new Error("Пароль должен содержать минимум 8 символов.");
  const signer = Wallet.createRandom();
  const keystore = await encryptKeystoreJson(
    { address: signer.address, privateKey: signer.privateKey }, password, { scrypt: { N: 1 << 15 } },
  );
  return { signer, keystore };
}

export async function restore(keystore: string, password: string): Promise<Prepared> {
  try {
    const json = JSON.parse(keystore);
    const crypto = json.Crypto ?? json.crypto;
    const params = crypto?.kdfparams;
    if (json.version !== 3 || crypto?.kdf !== "scrypt" || !params || keystore.length > 65536 ||
        ![params.n, params.r, params.p].every(n => Number.isSafeInteger(n) && n > 0) ||
        params.n > 131072 || params.r > 8 || params.p > 4 || params.dklen !== 32) throw new Error();
    const signer = await Wallet.fromEncryptedJson(keystore, password);
    if (getAddress(json.address) !== signer.address) throw new Error();
    return { keystore, signer };
  } catch {
    throw new Error("Проверьте файл ключа и пароль.");
  }
}

export function stored(address: string) {
  const json = localStorage.getItem("pshik-keystore");
  if (!json || getAddress(JSON.parse(json).address) !== getAddress(address)) {
    throw new Error("На устройстве нет ключа этого кошелька.");
  }
  return json;
}

export function save({ signer, keystore }: Prepared, profile: { name: string; group: string }) {
  // Те же имена, что в старом клиенте, открытом через /legacy.
  localStorage.setItem("pshik-keystore", keystore);
  localStorage.setItem("pshik-address", signer.address);
  localStorage.setItem("pshik-profile", JSON.stringify({ name: profile.name, group: profile.group }));
  active = signer;
  window.dispatchEvent(new Event("wallet-change"));
}

export function lock() {
  active = null;
  window.dispatchEvent(new Event("wallet-change"));
}
export function unlocked(address: string) {
  return !!active && active.address === getAddress(address);
}

export async function unlock(address: string, password: string) {
  const { signer } = await restore(stored(address), password);
  if (signer.address !== getAddress(address)) throw new Error("Ключ другого кошелька.");
  active = signer;
  window.dispatchEvent(new Event("wallet-change"));
}

export function signUnlink(address: string, origin: string, message: string) {
  const [site, action, binding, ...extra] = message.split("\n");
  if (!active || !unlocked(address) || site !== origin || extra.length ||
    action !== "Отвязать Telegram от кошелька " + address.toLowerCase() || !/^Привязка [\w-]+$/.test(binding)) {
    throw new Error("Проверьте привязку Telegram и повторите попытку.");
  }
  return active.signMessage(message);
}

export function signReport(address: string, program: number, intervals: number[][], message: string) {
  const expected = ["Табель «Пшик»", "Программа: " + program, "Адрес: " + getAddress(address),
    "Интервалы: " + JSON.stringify(intervals)].join("\n");
  if (!active || !unlocked(address) || expected !== message) throw new Error("Проверьте кошелёк и данные табеля.");
  return active.signMessage(expected);
}

export function signTransaction(address: string, transaction: TransactionRequest) {
  if (!active || !unlocked(address)) throw new Error("Сначала разблокируйте ключ.");
  return active.signTransaction(transaction);
}

export function download(address: string) {
  const blob = new Blob([stored(address)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "pshik-wallet-" + address.slice(2, 10) + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

export function forget(address: string) {
  lock();
  if (localStorage.getItem("pshik-address")?.toLowerCase() !== address.toLowerCase()) return;
  for (const key of ["pshik-keystore", "pshik-address", "pshik-profile"]) localStorage.removeItem(key);
  window.dispatchEvent(new Event("wallet-change"));
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", lock);
  window.addEventListener("storage", event => {
    if (!event.key || event.key === "pshik-keystore" || event.key === "pshik-address") lock();
  });
}
