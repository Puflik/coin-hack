"use client";

import { type ReactNode, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { ApiError } from "@/lib/api";
import { unlock, unlocked } from "@/lib/wallet";
import { useDeviceAddress } from "@/hooks/use-legacy-base";
import { Button } from "./ui/button";

export function Page({ title, children, shop }: { title: string; children: ReactNode; shop?: boolean }) {
  return <div className="page page-enter"><div className="container">
    <div className="page-head"><h1>{title}</h1>
      {shop && <div className="row gap-2 wrap">
        {[["/catalog","Каталог"],["/catalog/cart","Корзина"],["/orders","Мои заказы"]].map(([href, label]) =>
          <Button key={href} asChild variant="secondary" size="sm"><Link href={href}>{label}</Link></Button>)}
      </div>}
    </div>{children}
  </div></div>;
}

export function Photo({ url }: { url: string | null }) {
  return url ? <img className="w-full max-h-56 rounded-lg object-cover" alt=""
    src={url.startsWith("/assets/") ? "/legacy" + url : url} /> : null;
}

export function Login() {
  return <Button asChild><Link href="/login">Войти в кошелёк</Link></Button>;
}

const messages: Record<string, string> = {
  insufficient_stock: "Товара не хватает на складе.", catalog_changed: "Цена или остаток изменились. Проверьте корзину.",
  quote_expired: "Срок оплаты истёк. Оформите заказ заново.", cart_empty: "Корзина пуста.",
  product_not_found: "Товар недоступен.", cart_limit: "В корзине уже 40 разных товаров.",
};

export function Notice({ error, retry }: { error: unknown; retry?: () => void }) {
  if (!error) return null;
  if (error instanceof ApiError && error.status === 401) return <Login />;
  const message = error instanceof ApiError ? messages[error.code] || error.message :
    error instanceof Error && error.constructor === Error ? error.message : "Не удалось загрузить данные. Повторите попытку.";
  return <div role="alert" className="field__error mt-3">{message}
    {retry && <button className="btn btn--soft btn--sm" onClick={() => retry()}>Повторить</button>}</div>;
}

function subscribe(notify: () => void) {
  window.addEventListener("wallet-change", notify);
  return () => window.removeEventListener("wallet-change", notify);
}

export function Confirm({ address, label, action, children, sign = true, disabled }: {
  address: string; label: string; action: (form: FormData) => Promise<void>; children?: ReactNode; sign?: boolean; disabled?: boolean;
}) {
  const device = useDeviceAddress();
  const open = useSyncExternalStore(subscribe, () => unlocked(address), () => false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  if (sign && device?.toLowerCase() !== address.toLowerCase()) return <div className="mt-4">
    <p className="small mb-2">Для подписи войдите по логину или восстановите ключ на этом сайте.</p><Login /></div>;
  return <form className="mt-4" method="post" onSubmit={async e => {
    e.preventDefault();
    if (busy) return;
    const form = new FormData(e.currentTarget);
    const password = e.currentTarget.querySelector<HTMLInputElement>('input[name="password"]');
    if (password) password.value = "";
    setBusy(true);
    setError(null);
    try {
      if (sign && !unlocked(address)) await unlock(address, String(form.get("password")));
      await action(form);
    } catch (reason) { setError(reason); }
    finally { setBusy(false); }
  }}>
    <fieldset disabled={busy || disabled} className="border-0 m-0 p-0 min-w-0">
      {children}
      {sign && !open && <label className="field mt-3">Пароль кошелька
        <input type="password" className="input" name="password" required autoComplete="current-password" />
      </label>}
      <Button className="mt-3" type="submit">{busy ? "Подождите…" : label}</Button>
    </fieldset>
    <Notice error={error} />
  </form>;
}
