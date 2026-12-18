import { getAddress, Interface, Transaction } from "ethers";
import { walletApi, type PreparedTransfer } from "./student-wallet";
import { signTransaction } from "./wallet";
import { ApiError } from "./api";

const contract = new Interface(["function transfer(address to, uint256 amount, bytes32 op)"]);
const pendingKey = (address: string) => "pshik-transfer-" + address.toLowerCase();

export async function prepareTransfer(to: string, amount: number) {
  const [tx, network] = await Promise.all([walletApi.prepare(to, amount), walletApi.signing()]);
  const [receiver, value] = contract.decodeFunctionData("transfer", tx.data);
  if (getAddress(tx.to) !== getAddress(network.contract) || tx.data.length !== 202 ||
      receiver !== getAddress(to) || value !== BigInt(amount) || tx.nonce !== network.nonce) {
    throw new Error("Параметры перевода изменились. Проверьте сумму и адрес ещё раз.");
  }
  return tx;
}

export function pendingTransfer(address: string) {
  const raw = localStorage.getItem(pendingKey(address));
  if (!raw) return null;
  const tx = Transaction.from(raw);
  if (tx.from !== getAddress(address) || !tx.hash) throw new Error("Неверная подпись сохранённого перевода.");
  const [to, amount] = contract.decodeFunctionData("transfer", tx.data);
  return { raw, to: String(to), amount: Number(amount), hash: tx.hash };
}

export async function signTransfer(address: string, transaction: PreparedTransfer) {
  const raw = await signTransaction(address, transaction);
  if (pendingTransfer(address)) throw new Error("Сначала проверьте предыдущий перевод.");
  localStorage.setItem(pendingKey(address), raw);
}

// До получения ответа сохраняем точные байты. Повторный submit вернёт ту же квитанцию.
export async function submitTransfer(address: string) {
  const pending = pendingTransfer(address);
  if (!pending) throw new Error("Перевод уже обработан. Проверьте историю.");
  const clear = () => {
    if (localStorage.getItem(pendingKey(address)) === pending.raw) localStorage.removeItem(pendingKey(address));
  };
  try {
    const receipt = await walletApi.submit(pending.raw);
    if (receipt.hash !== pending.hash) throw new Error("Проверьте статус перевода в истории.");
    clear();
    if (receipt.status !== 1) throw new Error("Сеть отклонила перевод.");
    return pending;
  } catch (error) {
    if (error instanceof ApiError && error.status === 422) clear();
    throw error;
  }
}
