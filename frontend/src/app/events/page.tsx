"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSession } from "@/hooks/use-session";
import { api } from "@/lib/api";
import { eventsApi } from "@/lib/campus";
import { date } from "@/lib/student-wallet";
import { Page, Photo, Login, Notice } from "@/components/campus";

const filters = { all: "Все", rewarded: "С наградой", week: "Ближайшие 7 дней", mine: "Мои записи", saved: "Закладки" };

export default function Events() {
  const session = useSession();
  const address = session.data?.address;
  const [filter, setFilter] = useState("all");
  const [saved, setSaved] = useState<string[]>([]);
  const [warning, setWarning] = useState("");
  useEffect(() => {
    try {
      const ids = JSON.parse(localStorage.getItem("pshik-bookmarks") || "[]");
      if (Array.isArray(ids)) setSaved(ids);
    } catch { setWarning("Не удалось прочитать закладки."); }
  }, []);
  function bookmark(id: string) {
    const next = saved.includes(id) ? saved.filter(x => x !== id) : [...saved, id];
    try {
      localStorage.setItem("pshik-bookmarks", JSON.stringify(next));
      setSaved(next);
    } catch { setWarning("Браузер не разрешил сохранить закладку."); }
  }
  const mine = filter === "mine";
  const list = useQuery({ queryKey: mine ? ["enrollments", address] : ["events"], enabled: !mine || !!address,
    queryFn: ({ signal }) => mine ? eventsApi.mine(signal) : api.events(signal) });
  const now = Date.now();
  const visible = list.data?.filter(item => {
    if (filter === "saved") return saved.includes(item.id);
    if (filter === "rewarded") return item.chain_program_id != null;
    if (filter === "week") return Date.parse(item.ends_at) > now && Date.parse(item.starts_at) < now + 7 * 86400000;
    return true;
  });
  return <Page title="События">
    <p className="muted mb-4">Участвуй, отмечай время и получай листики после подтверждения организатором.</p>
    <div className="chips" role="group" aria-label="Фильтры афиши">
      {Object.entries(filters).filter(([id]) => address || !["mine","saved"].includes(id)).map(([id, name]) => <button key={id} aria-pressed={id === filter}
        className={id === filter ? "chip chip--active" : "chip"} onClick={() => setFilter(id)}>{name}</button>)}
    </div>
    {warning && <p role="alert">{warning}</p>}
    <div className="mt-4" aria-live="polite">
      {mine && !address && !session.isPending ? <Login /> : list.isPending ? "Загрузка…" :
        list.isError ? <Notice error={list.error} retry={list.refetch} /> :
        visible?.length ? <div className="masonry">{visible.map(item => <article key={item.id} className="card">
          <Photo url={item.photo_url} />
          <h3><Link href={"/events/" + item.id}>{item.title}</Link></h3>
          <p>{date(Date.parse(item.starts_at) / 1000)} · {item.location}</p>
          <p className="small">{Date.parse(item.ends_at) <= now ? "Завершено" :
            item.chain_program_id != null ? "С наградой PSH" : "Без начисления PSH"}</p>
          <div className="event-actions mt-3">
            <Link href={"/events/" + item.id} className="btn btn--primary btn--sm">Подробнее</Link>
            {address && <button className="btn btn--soft btn--sm" aria-pressed={saved.includes(item.id)} onClick={() => bookmark(item.id)}>
              {saved.includes(item.id) ? "В закладках" : "Сохранить"}</button>}
          </div>
        </article>)}</div> : <p className="card">По этому фильтру событий нет.</p>}
    </div>
    <div className="card card--cream mt-6 row gap-4 wrap">
      <img src="/assets/mascot/st-coins.webp" width={72} alt="" />
      <div className="grow"><h3>Как считаются листики</h3>
        <p className="muted small">Ставка указана для каждой роли. Время в афише — по Екатеринбургу.</p></div>
    </div>
  </Page>;
}
