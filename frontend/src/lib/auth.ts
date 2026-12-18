import { z } from "zod";
import { ApiError, request } from "./api";
import { create, proof, restore, save, stored } from "./wallet";

type Credentials = { login: string; password: string };
export type Input =
  | ({ mode: "join"; name: string; group: string } & Credentials)
  | ({ mode: "login" } & Credentials)
  | { mode: "restore"; file: File; password: string }
  | { mode: "device"; address: string; password: string };

export function errorText(error: unknown) {
  if (error instanceof ApiError && error.status === 401) return "Неверный логин или пароль.";
  if (error instanceof ApiError && error.status === 409) return "Этот логин уже занят.";
  if (error instanceof ApiError && error.status < 500) return error.message;
  if (error instanceof TypeError) return "Не удалось связаться с сервером. Повторите попытку.";
  if (error instanceof Error && error.constructor === Error) return error.message;
  return "Не удалось открыть кошелёк. Повторите попытку.";
}

async function prepare(input: Input) {
  const { password } = input;
  if (input.mode === "restore") {
    if (input.file.size > 65536) throw new Error("Файл ключа слишком большой.");
    return restore(await input.file.text(), password);
  }
  if (input.mode === "device") return restore(stored(input.address), password);
  if (input.mode === "join") return create(password);
  const account = await request("v1/auth/keystore", z.object({ keystore: z.string() }), {
    method: "POST", body: { login: input.login, proof: await proof(input.login, password) },
  });
  return restore(account.keystore, password);
}

export async function authenticate(input: Input, origin: string) {
  const key = await prepare(input);
  const address = key.signer.address;
  const previous = localStorage.getItem("pshik-address");
  if (previous && previous.toLowerCase() !== address.toLowerCase()) {
    if (localStorage.getItem("pshik-pending")) throw new Error("Сначала завершите операцию предыдущего кошелька.");
    if (!window.confirm("Заменить сохранённый ключ другого кошелька? Убедитесь, что у вас есть его резервная копия.")) return null;
  }

  const { message } = await request("v1/auth/challenge", z.object({ message: z.string() }), {
    method: "POST", body: { address },
  });
  const lines = message.split("\n");
  if (lines.length !== 7 || lines[0] !== "Вход в учебную сеть «Пшик»" || lines[1] !== "Сайт: " + origin ||
      lines[2] !== "Адрес: " + address || lines[3] !== "Сеть: 734903" ||
      !/^Контракт: 0x[a-fA-F0-9]{40}$/.test(lines[4]) || !/^Одноразовый код: [a-f0-9]{32}$/.test(lines[5]) ||
      !/^Действует до: [\dT:.Z-]+$/.test(lines[6])) {
    throw new Error("Сеть вернула неизвестный запрос подписи.");
  }
  const signature = await key.signer.signMessage(message);
  const registration = input.mode === "join" ? {
    login: input.login, name: input.name, group: input.group, keystore: key.keystore,
    proof: await proof(input.login, input.password),
  } : null;
  const { profile } = await request(registration ? "v1/auth/register" : "v1/auth/login",
    z.object({ profile: z.object({ name: z.string(), group: z.string() }) }),
    { method: "POST", body: { address, signature, ...registration } });
  save(key, profile);
  return { address, ...profile };
}

export function logout() {
  return request("v1/auth/logout", z.undefined(), { method: "POST", body: {} });
}
