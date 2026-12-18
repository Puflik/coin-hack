"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Back, State, useStudent } from "@/components/wallet/common";
import { Transactions } from "@/components/wallet/transactions";
import { date, walletApi, type Entry } from "@/lib/student-wallet";

function Filter({ label, options, value, change }: {
  label: string; options: Record<string, string>; value: string; change: (key: string) => void;
}) {
  return <div className="chips" role="group" aria-label={label}>
    {Object.entries(options).map(([id, name]) =>
      <button key={id} className={id === value ? "chip chip--active" : "chip"}
        onClick={() => change(id)} aria-pressed={id === value}>{name}</button>)}
  </div>;
}

export default function History() {
  const { address } = useStudent();
  const [month, setMonth] = useState("");
  const [kind, setKind] = useState("");
  const [status, setStatus] = useState("");
  const query = useQuery({ queryKey: ["history", address], queryFn: ({ signal }) => walletApi.history(signal), refetchInterval: 30000 });
  if (!query.data) return <State error={query.error} retry={query.refetch} />;
  const months: Record<string, string> = { "": "Все месяцы" };
  const days = new Map<string, Entry[]>();
  for (const entry of query.data) {
    const period = date(entry.time, "month");
    months[period] = period;
    const type = entry.kind === "order-payment" ? "order" : entry.kind;
    if ((month && month !== period) || (kind && kind !== type) || (status && status !== entry.status)) continue;
    const key = date(entry.time, "day");
    if (!days.has(key)) days.set(key, []);
    days.get(key)!.push(entry);
  }
  return <div className="container" style={{ maxWidth: 760 }}>
    <Back />
    <div className="page-head"><div><h1>История операций</h1>
      <p className="page-head__sub muted">Выберите операцию, чтобы открыть квитанцию. Время указано по Екатеринбургу.</p>
    </div></div>
    <Filter label="Период" value={month} change={setMonth} options={months} />
    <Filter label="Тип" value={kind} change={setKind} options={{ "": "Все типы", reward: "Начисления", order: "Покупки",
      transfer: "Переводы", "order-refund": "Возвраты", grant: "Казна" }} />
    <Filter label="Статус" value={status} change={setStatus}
      options={{ "": "Любой статус", confirmed: "Подтверждено", reserved: "В резерве" }} />
    {days.size ? Array.from(days, ([day, items]) => <section key={day}>
      <h3 className="mt-6 mb-2">{day}</h3>
      <div className="card card--glass"><Transactions items={items} /></div>
    </section>) : <div className="empty">
      <img src="/assets/mascot/st-faint.webp" alt="" /><h3>{query.data.length ? "Операций по фильтрам нет" : "Операций пока нет"}</h3>
      {!!query.data.length && <button className="btn btn--soft" onClick={() => {
        setMonth(""); setKind(""); setStatus("");
      }}>Сбросить фильтры</button>}
    </div>}
  </div>;
}
