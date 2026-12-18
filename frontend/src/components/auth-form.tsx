"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Shield, Upload, Wallet } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useDeviceAddress, useSession } from "@/hooks/use-legacy-base";
import { authenticate, errorText, type Input } from "@/lib/auth";
import { Button } from "./ui/button";

const modes = {
  device: "Ключ этого устройства", join: "Новый кошелёк", restore: "Из файла",
} as const;

function readInput(form: HTMLFormElement, mode: Input["mode"], address: string | null): Input {
  const values = new FormData(form);
  const password = String(values.get("password"));
  if (mode === "device") {
    if (!address) throw new Error("На устройстве нет ключа.");
    return { mode, address, password };
  }
  if (mode === "restore") {
    const file = values.get("file");
    if (!(file instanceof File) || !file.size) throw new Error("Выберите файл ключа.");
    return { mode, file, password };
  }
  const login = String(values.get("login")).trim().toLowerCase();
  if (!/^[a-z0-9_.-]{3,48}$/.test(login)) throw new Error("Логин — от 3 до 48 латинских букв, цифр или знаков . _ -");
  if (mode === "login") return { mode, login, password };
  const name = String(values.get("name")).trim();
  if (name.length < 2) throw new Error("Укажите имя и фамилию.");
  if (password !== values.get("repeat")) throw new Error("Пароли не совпадают.");
  return { mode: "join", login, password, name, group: String(values.get("group")).trim() };
}

export function AuthForm({ initial, origin }: { initial: "login" | "join"; origin: string }) {
  const [mode, setMode] = useState<Input["mode"]>(initial);
  const address = useDeviceAddress();
  const { data: me } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const router = useRouter();
  const cache = useQueryClient();
  const join = mode === "join";
  const login = mode === "login";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    setError("");
    setBusy(true);
    try {
      const account = await authenticate(readInput(form, mode, address), origin);
      if (!account) return;
      form.reset();
      await cache.cancelQueries({ queryKey: ["me"] });
      cache.removeQueries({ queryKey: ["wallet"] });
      cache.setQueryData(["me"], account);
      router.replace("/keys");
    } catch (reason) {
      setError(errorText(reason));
    } finally { setBusy(false); }
  }

  return <div className="auth-wrap"><div className="auth-card">
    {!login && <div className="auth-card__logo"><img src="/assets/mascot/st-wave.webp" alt="" /></div>}
    <div>
      <h1 style={login ? undefined : { fontSize: "var(--fs-h2)" }}>{login ? "Вход в Пшик" : "Кошелёк «Пшик»"}</h1>
      {!login && <p className="muted small mt-2">Ключ создаётся в браузере. Сеть регистрирует кошелёк по подписи одноразового запроса.</p>}
      {me && <p className="small mt-2">Вы вошли как <Link href="/keys">{me.name}</Link>. Новый вход сменит аккаунт.</p>}
    </div>
    {!login && <>
      <Link href="/login">Уже есть аккаунт? Войти по логину</Link>
      <div className="chips justify-center">
        {(Object.keys(modes) as (keyof typeof modes)[]).map(id => (id !== "device" || address) &&
          <button type="button" className={id === mode ? "chip chip--active" : "chip"} key={id}
            aria-pressed={id === mode} disabled={busy} onClick={() => { setError(""); setMode(id); }}>
            {modes[id]}
          </button>)}
      </div>
    </>}
    <form key={mode} method="post" className="left" onSubmit={submit} aria-busy={busy}>
      {(join || login) && <label className="field">Логин
        <input name="login" className="input" autoComplete="username" required maxLength={48} autoCapitalize="none" />
      </label>}
      {join && <>
        <label className="field"><span className="field__label">Имя и фамилия</span>
          <input className="input" name="name" autoComplete="name" required maxLength={60} placeholder="Алина Ковалёва" />
        </label>
        <label className="field"><span className="field__label">Учебная группа</span>
          <input className="input" name="group" maxLength={24} placeholder="ИСТб-2401" />
        </label>
      </>}
      {mode === "restore" && <label className="field">Файл ключа
        <input className="input" name="file" type="file" accept=".json,application/json" required />
      </label>}
      {mode === "device" && <p className="muted small break-all">{address}</p>}
      <label className="field">{login ? "Пароль" : mode === "restore" ? "Пароль от файла" : "Пароль этого устройства"}
        <input className="input" name="password" type="password" required minLength={join ? 8 : undefined}
          autoComplete={join ? "new-password" : "current-password"} />
      </label>
      {join && <>
        <p className="field__hint">Минимум 8 символов. Пароль шифрует ключ в браузере. Восстановить пароль нельзя.</p>
        <label className="field">Повторите пароль
          <input className="input" type="password" name="repeat" autoComplete="new-password" required minLength={8} />
        </label>
        <label className="row gap-2 small mt-2">
          <input type="checkbox" required />
          <span>Понимаю, что это учебная сеть. Листики не имеют денежной стоимости, а копия ключа защищена моим паролем.</span>
        </label>
      </>}
      {error && <p className="field__error mt-2" role="alert">{error}</p>}
      <Button type="submit" className="btn--block mt-4" disabled={busy}>
        {busy ? "Открываем кошелёк…" : login ? "Войти" : mode === "restore" ?
          <><Upload className="icon" /> Восстановить кошелёк</> :
          <><Wallet className="icon" /> {join ? "Создать кошелёк и подать заявку" : "Открыть кошелёк"}</>}
      </Button>
    </form>
    {login ? <Link className="btn" href="/join">Создать кошелёк или восстановить из файла</Link> :
      <p className="muted micro"><Shield className="icon icon--sm" /> Сервер хранит зашифрованную копию кошелька. Пароль расшифровывает её в браузере.</p>}
  </div></div>;
}
