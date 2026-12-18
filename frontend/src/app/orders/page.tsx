"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSession } from "@/hooks/use-legacy-base";
import { shop } from "@/lib/campus";
import { Page, Login, Notice } from "@/components/campus";
import { OrderCard, orderStates } from "@/components/order";

export default function Orders() {
  const [filter,setFilter] = useState("all");
  const session = useSession();
  const address = session.data?.address;
  const query = useQuery({ queryKey: ["orders", address], enabled: !!address,
    queryFn: ({ signal }) => shop.orders(signal),
    refetchInterval: q => q.state.data?.some(o => o.status === "paying") ? 4000 : false });
  const visible = query.data?.filter(o => filter === "all" || filter === (o.picked_up_at ? "issued" : o.status));
  return <Page title="Мои заказы" shop>
    <div className="chips mb-3">{["all","paid","issued","paying","failed"].map(key =>
      <button key={key} className={filter === key ? "chip chip--active" : "chip"} aria-pressed={filter === key}
        onClick={() => setFilter(key)}>{orderStates[key] || "Все"}</button>)}</div>
    {!address && !session.isPending ? <Login /> : query.isPending ? "Загрузка…" :
      query.error ? <Notice error={query.error} retry={query.refetch} /> :
      visible?.length ? <div className="col gap-4">{visible.map(o => <OrderCard key={o.id} order={o} />)}</div> :
      <p className="card">Заказов пока нет.</p>}
  </Page>;
}
