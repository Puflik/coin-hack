"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient, useMutation } from "@tanstack/react-query";
import { z } from "zod";
import { ApiError } from "@/lib/api";
import { shop, type Quote } from "@/lib/campus";
import { money } from "@/lib/student-wallet";
import { useSession } from "@/hooks/use-legacy-base";
import { Page, Login, Notice, Confirm } from "@/components/campus";
import { Items } from "@/components/order";
import { Button } from "@/components/ui/button";

export default function CartPage() {
  const session = useSession();
  const address = session.data?.address;
  return <Page title="Корзина" shop>{session.isPending ? "Загрузка…" : address ?
    <Cart key={address} address={address} /> : <Login />}</Page>;
}

const saved = z.object({ id: z.uuid(), raw: z.string().regex(/^0x[0-9a-f]+$/i) });

function Cart({ address }: { address: string }) {
  const cache = useQueryClient();
  const router = useRouter();
  const storage = "pshik-payment-" + address.toLowerCase();
  const [quote, setQuote] = useState<Quote>();
  const [pending, setPending] = useState<z.infer<typeof saved> | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const checkoutId = useRef("");
  const key = ["cart", address];
  const query = useQuery({ queryKey: key, queryFn: ({ signal }) => shop.cart(signal) });
  const cart = query.data;
  useEffect(() => {
    const raw = localStorage.getItem(storage);
    if (raw) setPending(saved.parse(JSON.parse(raw)));
  }, [storage]);
  const change = useMutation({
    mutationFn: ({ id, quantity }: { id: string; quantity: number }) => shop.quantity(id, quantity),
    onSuccess: data => { checkoutId.current = ""; cache.setQueryData(key, data); },
  });
  const checkout = useMutation({
    mutationFn: () => shop.checkout(checkoutId.current ||= crypto.randomUUID()),
    onSuccess: data => { setQuote(data); checkoutId.current = ""; },
    onError: () => { void query.refetch(); },
  });
  const busy = checkout.isPending || change.isPending;

  async function pay() {
    setSubmitting(true);
    try {
      let payment = pending;
      if (!payment && quote) {
        if (localStorage.getItem(storage)) throw new Error("Обновите страницу для проверки предыдущей оплаты.");
        payment = { id: quote.id, raw: await shop.sign(address, quote) };
        localStorage.setItem(storage, JSON.stringify(payment));
        setPending(payment);
      }
      if (!payment) return;
      const order = await shop.pay(payment.id, payment.raw);
      localStorage.removeItem(storage);
      for (const name of ["cart","orders","order","products","product","dashboard","wallet","transfer-balance","history"]) {
        void cache.invalidateQueries({ queryKey: [name] });
      }
      router.replace("/orders/" + order.id);
    } catch (reason) {
      if (reason instanceof ApiError && [404,409,422].includes(reason.status)) {
        localStorage.removeItem(storage);
        setPending(null);
        void query.refetch();
      }
      throw reason;
    } finally { setSubmitting(false); }
  }

  if (pending || quote) return <article className="card">
    <h2>Подтверждение покупки</h2>
    {quote && <><Items order={quote} /><b>К оплате {money(quote.total_psh)}</b></>}
    {pending && !submitting && <p>Проверяем предыдущую оплату. Повторно будет отправлена та же подпись.</p>}
    <Confirm address={address} label={pending ? "Проверить оплату" : "Подписать и оплатить"}
      action={pay} sign={!pending} disabled={submitting} />
    {!pending && <Button variant="secondary" className="mt-3" disabled={submitting}
      onClick={() => setQuote(undefined)}>Назад в корзину</Button>}
  </article>;
  if (!cart) return query.isPending ? "Загрузка…" : <Notice error={query.error} retry={query.refetch} />;
  if (!cart.items.length) return <p className="card">Корзина пуста. <Link href="/catalog">Перейти в каталог</Link></p>;
  return <div className="col gap-4">
    {cart.items.map(item => {
      const limit = item.status === "active" ? Math.min(99, item.stock) : 0;
      const adjust = (quantity: number) => change.mutate({ id: item.product_id, quantity });
      return <article className="card" key={item.product_id}>
        <h3>{item.title}</h3>
        <p>{money(item.price_psh)} за единицу · В наличии {item.status === "active" ? item.stock : 0}</p>
        <div className="row gap-2 wrap mt-3">
          <Button size="sm" variant="secondary" disabled={busy} aria-label="Уменьшить количество"
            onClick={() => adjust(item.quantity - 1)}>−</Button>
          <b>{item.quantity}</b>
          <Button size="sm" variant="secondary" disabled={busy || item.quantity >= limit} aria-label="Увеличить количество"
            onClick={() => adjust(item.quantity + 1)}>+</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => adjust(0)}>Удалить</Button>
        </div>
      </article>;
    })}
    <b>Итого {money(cart.total_psh)}</b>
    <Button disabled={busy} onClick={() => checkout.mutate()}>Оформить заказ</Button>
    <Notice error={change.error || checkout.error} />
  </div>;
}
