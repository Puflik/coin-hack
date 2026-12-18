import Link from "next/link";
import { type Order } from "@/lib/campus";
import { money, date } from "@/lib/student-wallet";
import { Copy, Row } from "./wallet/common";

export const orderStates: Record<string,string> = {
  quoted: "Ожидает оплаты", paying: "Проверяем оплату", paid: "К выдаче", failed: "Оплата отклонена", issued: "Выдан",
};

export function Items({ order }: { order: Order }) {
  return <dl className="kv">{order.items.map(item => <div className="kv-row" key={item.product_id}>
    <dt>{item.title} × {item.quantity}<br /><small>{item.pickup_location} {item.pickup_details}</small></dt>
    <dd>{money(item.unit_price_psh * item.quantity)}</dd>
  </div>)}</dl>;
}

export function OrderCard({ order, detail }: { order: Order; detail?: boolean }) {
  const state = order.picked_up_at ? "issued" : order.status;
  return <article className="order-card">
    <div className="order-card__top">
      <div><h3>{order.items.map(i => i.title).join(", ")}</h3>
        <span className="muted small">{date(Date.parse(order.created_at) / 1000)}</span>
        <p><b>{money(order.total_psh)}</b></p>
      </div>
      <span className={"badge badge--" + (state === "issued" ? "ok" : state === "failed" ? "err" : "wait")}>{orderStates[state]}</span>
    </div>
    {detail && <Items order={order} />}
    {order.picked_up_at && <p>Получен {date(Date.parse(order.picked_up_at) / 1000)}</p>}
    {state === "paid" && [...new Set(order.items.map(i => i.pickup_location))].map(location => {
      const items = order.items.filter(i => i.pickup_location === location);
      return <p key={location} className="small mt-2">
        {items.length !== order.items.length && <b>{items.map(i => i.title).join(", ")} · </b>}
        {items.reduce((sum,i) => sum + i.quantity, 0) > 1 ? "Товары ждут вас по адресу" : "Товар ждёт вас по адресу"} «{location}»
      </p>;
    })}
    {detail && order.payment_receipt && <dl className="kv mt-3">
      <Row label="Блок оплаты">{order.payment_receipt.block}</Row>
      <Row label="Хеш оплаты"><Copy className="linklike hash" value={order.payment_receipt.hash}>{order.payment_receipt.hash}</Copy></Row>
    </dl>}
    <div className="row gap-3 wrap mt-3">
      {!detail && <Link className="btn btn--soft btn--sm" href={"/orders/" + order.id}>Подробнее</Link>}
      {state === "paid" && <Link className="btn btn--primary btn--sm" href="/qr">Мой QR-код</Link>}
    </div>
  </article>;
}
