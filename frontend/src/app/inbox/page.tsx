"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Bell } from "lucide-react";
import { useSession } from "@/hooks/use-legacy-base";
import { walletApi, date, money } from "@/lib/student-wallet";
import { eventsApi, shop } from "@/lib/campus";
import { describe } from "@/components/wallet/transactions";
import { Login, Notice, Page } from "@/components/campus";

export default function Inbox() {
  const session = useSession();
  const address = session.data?.address;
  return <Page title="Уведомления">{session.isPending ? "Загрузка…" : !address ? <Login /> :
    <Feed key={address} address={address} />}</Page>;
}

function Feed({ address }: { address: string }) {
  const storage = "pshik-read-" + address.toLowerCase();
  const [read, setRead] = useState<string[]>([]);
  useEffect(() => {
    try {
      const value = JSON.parse(localStorage.getItem(storage) || "[]");
      if (Array.isArray(value)) setRead(value);
    } catch { /* Состояние прочтения доступно в этой вкладке. */ }
  }, [storage]);
  function mark(ids: string[]) {
    const next = Array.from(new Set([...read,...ids])).slice(-500);
    setRead(next);
    try { localStorage.setItem(storage, JSON.stringify(next)); } catch { /* Хранилище недоступно. */ }
  }
  const history = useQuery({ queryKey: ["history", address], queryFn: ({ signal }) => walletApi.history(signal) });
  const orders = useQuery({ queryKey: ["orders", address], queryFn: ({ signal }) => shop.orders(signal) });
  const events = useQuery({ queryKey: ["enrollments", address], queryFn: ({ signal }) => eventsApi.mine(signal) });
  const details = useQueries({ queries: (events.data || []).filter(e => e.chain_program_id != null).map(e => ({
    queryKey: ["event", e.id, address], staleTime: 30000,
    queryFn: ({ signal }: { signal: AbortSignal }) => eventsApi.get(e.id, true, signal),
  })) });
  const messages = (history.data || []).filter(e => e.delta > 0 && e.kind !== "sale").map(e => ({
    id: "flow:" + e.id, time: e.time, title: describe(e).title + " · +" + money(e.delta),
    text: describe(e).meta, href: "/wallet/history/" + e.id,
  }));
  for (const order of orders.data || []) {
    if (order.picked_up_at) messages.push({ id: "order:" + order.id, time: Date.parse(order.picked_up_at) / 1000,
      title: "Заказ выдан", text: order.items.map(i => i.title).join(", "), href: "/orders/" + order.id });
  }
  for (const { data } of details) {
    const report = data?.enrollment?.report;
    if (data && report?.submittedAt && ["rejected","review"].includes(report.status)) {
      messages.push({ id: "report:" + data.id + report.status + report.submittedAt, time: report.submittedAt,
        title: (report.status === "review" ? "Табель на сверке · " : "Табель не принят · ") + data.title,
        text: report.reason || "", href: "/events/" + data.id });
    }
  }
  messages.sort((a,b) => b.time - a.time);
  const sources = [history,orders,events,...details];
  const failed = sources.find(s => s.error);
  return <>
    {failed && <Notice error={failed.error} retry={failed.refetch} />}
    {messages.some(m => !read.includes(m.id)) && <button className="btn btn--ghost btn--sm mb-4"
      onClick={() => mark(messages.map(m => m.id))}>Прочитать все</button>}
    {messages.length ? <div className="card">{messages.map(m =>
      <Link href={m.href} key={m.id} className={read.includes(m.id) ? "notif-row" : "notif-row notif-row--unread"}
        onClick={() => mark([m.id])}>
        <Bell className="icon" /><span className="grow"><b className="notif-row__title">{m.title}</b>
          <span className="muted small block">{m.text}</span></span><span className="micro">{date(m.time)}</span>
      </Link>)}</div> : !failed && <p>{sources.some(s => s.isPending) ? "Загрузка…" : "Уведомлений пока нет."}</p>}
  </>;
}
