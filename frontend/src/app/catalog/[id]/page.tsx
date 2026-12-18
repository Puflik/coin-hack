"use client";

import { useParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Login, Page, Photo, Notice } from "@/components/campus";
import { useSession } from "@/hooks/use-legacy-base";
import { money } from "@/lib/student-wallet";
import { shop } from "@/lib/campus";

export default function Product() {
  const { id } = useParams<{ id: string }>();
  const address = useSession().data?.address;
  const cache = useQueryClient();
  const query = useQuery({ queryKey: ["product", id], queryFn: ({ signal }) => shop.get(id, signal) });
  const p = query.data;
  const add = useMutation({ mutationFn: async () => {
    const cart = await shop.cart();
    const current = cart.items.find(item => item.product_id === id)?.quantity ?? 0;
    if (current >= Math.min(99, p?.stock ?? 0)) throw new Error("В корзине уже максимальное количество.");
    const updated = await shop.quantity(id, current + 1);
    cache.setQueryData(["cart", address], updated);
    return current + 1;
  } });
  return <Page title="Товар" shop>
    {query.isPending ? "Загрузка…" : !p ? <Notice error={query.error} retry={query.refetch} /> :
      <article className="card"><Photo url={p.photo_url} />
        <h2>{p.title}</h2><p>{p.description}</p>
        <p className="mt-3"><b>{money(p.price_psh)}</b> · В наличии {p.stock}</p>
        <p className="muted small mb-4">Получение · {p.pickup_location} {p.pickup_details}</p>
        {!address ? <Login /> : <button className="btn btn--primary" disabled={!p.stock || add.isPending}
          onClick={() => add.mutate()}>В корзину</button>}
        {add.isSuccess && <p role="status" className="mt-2">В корзине · {add.data} шт.</p>}
        <Notice error={add.error} />
      </article>}
  </Page>;
}
