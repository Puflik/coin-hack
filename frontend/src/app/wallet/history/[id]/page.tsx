"use client";

import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Back, Copy, Row, State, useStudent } from "@/components/wallet/common";
import { describe } from "@/components/wallet/transactions";
import { date, money, short, walletApi } from "@/lib/student-wallet";

export default function Receipt() {
  const { id } = useParams<{ id: string }>();
  const { address } = useStudent();
  const valid = /^0x[a-fA-F0-9]{64}(?::|%3A)\d+$/i.test(id);
  const query = useQuery({ queryKey: ["receipt", address, id], enabled: valid,
    queryFn: ({ signal }) => walletApi.receipt(decodeURIComponent(id), signal) });
  const network = useQuery({ queryKey: ["signing", address], queryFn: walletApi.signing });
  if (!valid) return <div className="container"><Back history /><h2>Операция не найдена</h2></div>;
  const e = query.data;
  if (!e) return <State error={query.error} retry={query.refetch} />;
  const incoming = e.delta >= 0;
  const { title, meta } = describe(e);
  return <div className="container" style={{ maxWidth: 640 }}>
    <Back history />
    <div className="card">
      <div className="row-2"><div>
        <div className="muted small">{incoming ? "Поступление" : "Списание"}</div>
        <div className={"chart-price sum--" + (incoming ? "in" : "out")}>{incoming ? "+" : "−"}{money(Math.abs(e.delta))}</div>
      </div>
      {e.status === "reserved" ? <span className="badge badge--wait">К выдаче</span>
        : <span className="badge badge--ok">Подтверждено</span>}</div>
      <h2 className="mt-4">{title}</h2><p className="muted small">{meta}</p>
      <dl className="kv mt-4">
        {e.kind === "transfer" && <><Row label={incoming ? "Отправитель" : "Получатель"}>{e.counterpartyName}</Row>
          <Row label="Адрес"><code className="hash">{e.counterparty}</code></Row></>}
        {e.orderId && <Row label="Заказ"><a href={"/orders/" + e.orderId}>Открыть заказ</a></Row>}
        {e.reward?.role && <Row label="Роль">{e.reward.role}</Row>}
        {e.reward?.rate != null && <Row label="Ставка">{money(e.reward.rate)}/ч</Row>}
        {e.reward?.seconds != null && <Row label="Подтверждено">{Math.floor(e.reward.seconds / 60)} мин</Row>}
        <Row label="Дата">{date(e.time)} · Екатеринбург</Row>
        <Row label="Блок">{e.block}</Row>
        <Row label="Хеш операции"><Copy className="linklike hash" value={e.tx}>{short(e.tx)}</Copy></Row>
        {network.data && <Row label="Контракт">{short(network.data.contract)} · сеть {network.data.chainId}</Row>}
      </dl>
      {e.kind !== "transfer" && <a className="btn btn--ghost btn--sm mt-6" href={"/support?ref=" + e.tx}>Обращение в поддержку</a>}
    </div>
  </div>;
}
