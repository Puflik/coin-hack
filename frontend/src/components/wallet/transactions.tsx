import Link from "next/link";
import { ArrowDownLeft, Box, Gift, Info, RefreshCw, Send, Sparkles } from "lucide-react";
import { type Entry, date, money } from "@/lib/student-wallet";

export function describe(e: Entry) {
  switch (e.kind) {
    case "grant": return { Icon: Gift, title: "Начисление из казны", meta: "Решение совета" };
    case "transfer": return {
      Icon: e.delta < 0 ? Send : ArrowDownLeft,
      title: (e.delta < 0 ? "Перевод · " : "Перевод от ") + (e.counterpartyName || e.counterparty),
      meta: "Перевод внутри закрытой сети",
    };
    case "order-payment": return { Icon: Box, title: "Оплата заказа", meta: "Оплата листиками" };
    case "order": return { Icon: Box, title: "Заказ №" + (e.ref + 1), meta: "Резерв до выдачи" };
    case "order-refund": return { Icon: RefreshCw, title: "Возврат за заказ №" + (e.ref + 1), meta: "Возврат листиков" };
    case "reward": return { Icon: Sparkles, title: e.reward?.title || "Начисление за участие",
      meta: e.reward?.seconds ? "Подтверждено " + Math.floor(e.reward.seconds / 60) + " мин" : "Награда за участие" };
    default: return { Icon: Info, title: "Движение средств", meta: e.kind };
  }
}

export function Transactions({ items }: { items: Entry[] }) {
  return <div className="list">{items.map(entry => {
    const { Icon, title, meta } = describe(entry);
    const dir = entry.delta < 0 ? "out" : "in";
    return <Link key={entry.id} className="tx-row" href={"/wallet/history/" + entry.id}>
      <span className={"tx-row__icon tx-row__icon--" + dir}><Icon className="icon" /></span>
      <span className="grow">
        <span className="tx-row__title">{title}</span>
        <span className="tx-row__meta">{meta} · {date(entry.time)}</span>
      </span>
      <span className="tx-row__right">
        <span className={"tx-row__sum sum--" + dir}>{entry.delta < 0 ? "−" : "+"}{money(Math.abs(entry.delta))}</span>
        {entry.status === "reserved" && <span className="badge badge--wait">К выдаче</span>}
      </span>
    </Link>;
  })}</div>;
}
