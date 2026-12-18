"use client";

import { useState, useSyncExternalStore, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Download, Lock, LogOut, Wallet } from "lucide-react";
import { useDeviceAddress, useSession } from "@/hooks/use-legacy-base";
import { download, forget, lock, unlock, unlocked } from "@/lib/wallet";
import { errorText, logout } from "@/lib/auth";
import { Button } from "./ui/button";
import { Skeleton } from "./ui/skeleton";

function subscribe(notify: () => void) {
  window.addEventListener("wallet-change", notify);
  return () => window.removeEventListener("wallet-change", notify);
}

export function Keys() {
  const { data: me, isPending, isError, refetch } = useSession();
  const address = useDeviceAddress();
  const hasKey = !!me && address?.toLowerCase() === me.address.toLowerCase();
  const open = useSyncExternalStore(subscribe, () => !!me && unlocked(me.address), () => false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const router = useRouter();
  const cache = useQueryClient();

  async function run(action: () => void | Promise<void>) {
    setError("");
    setBusy(true);
    try { await action(); }
    catch (reason) { setError(errorText(reason)); }
    finally { setBusy(false); }
  }

  function decrypt(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!me || busy) return;
    const form = event.currentTarget;
    const password = String(new FormData(form).get("password"));
    form.reset();
    void run(() => unlock(me.address, password));
  }

  async function leave() {
    if (!me || !window.confirm("Выйти из аккаунта? Для повторного входа потребуется логин и пароль или резервная копия ключа.")) return;
    await logout();
    forget(me.address);
    await cache.cancelQueries();
    cache.setQueryData(["me"], null);
    cache.removeQueries({ queryKey: ["wallet"] });
    router.replace("/login");
  }

  if (isPending) return <div className="auth-wrap"><Skeleton className="h-80 w-full max-w-md" /></div>;
  if (isError) return <div className="auth-wrap"><div className="auth-card">Не удалось загрузить профиль.
    <Button onClick={() => refetch()}>Повторить</Button></div></div>;
  if (!me) return <div className="auth-wrap"><div className="auth-card">
    <h1>Кошелёк «Пшик»</h1>
    <Button asChild><Link href="/login">Войти</Link></Button>
    <Link href="/join">Создать или восстановить кошелёк</Link>
    {address && <Button variant="secondary" onClick={() => run(() => download(address))}>Скачать копию ключа устройства</Button>}
    {error && <p role="alert" className="field__error">{error}</p>}
  </div></div>;

  return <div className="page page-enter"><div className="container">
    <div className="section-head"><h1>{me.name}</h1><Link href="/profile">Весь профиль</Link></div>
    <div className="card">
      <h2><Wallet className="icon" /> Ключ кошелька</h2>
      <p className="small muted mt-2 break-all">{me.address}</p>
      {hasKey ? <>
        <p className="mt-4">{open ? "Ключ разблокирован в этой вкладке." : "Ключ заблокирован."}</p>
        <p className="muted small mt-2">Копия ключа зашифрована. Храните её отдельно от пароля.</p>
        {!open && <form method="post" className="mt-4" onSubmit={decrypt}>
          <label className="field">Пароль кошелька
            <input className="input" type="password" autoComplete="current-password" name="password" required />
          </label>
          <Button className="mt-2" size="sm" disabled={busy}>Разблокировать ключ</Button>
        </form>}
        <div className="row gap-3 wrap mt-4">
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => run(() => download(me.address))}>
            <Download className="icon icon--sm" /> Скачать копию ключа
          </Button>
          {open && <Button variant="ghost" size="sm" onClick={lock}><Lock className="icon icon--sm" /> Заблокировать ключ</Button>}
        </div>
      </> : <>
        <p className="muted mt-4">На этом сайте пока нет локальной копии ключа. Войдите по логину или восстановите ключ из файла.</p>
        <div className="row gap-3 wrap mt-4">
          <Button asChild size="sm"><Link href="/login">Войти по логину</Link></Button>
          <Button asChild size="sm" variant="secondary"><Link href="/join">Восстановить ключ</Link></Button>
        </div>
      </>}
      {error && <p role="alert" className="field__error mt-2">{error}</p>}
    </div>
    <div className="row gap-3 wrap mt-4">
      <Button asChild><Link href="/wallet">Мой кошелёк</Link></Button>
      <Button variant="ghost" size="sm" disabled={busy} onClick={() => run(leave)}>
        <LogOut className="icon icon--sm" /> Выйти из аккаунта
      </Button>
    </div>
  </div></div>;
}
