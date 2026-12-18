import Link from "next/link";
import { Page } from "@/components/campus";

export default function About() {
  return <Page title="Как устроен «Пшик»">
    <div className="steps">
      <article className="card"><h3>Участие</h3><p>Выберите <Link href="/events">событие</Link> и роль. На месте покажите организатору свой QR-код.</p></article>
      <article className="card"><h3>Начисления</h3><p>Если у роли есть ставка, заполните и подпишите табель. После проверки начисление появится в <Link href="/wallet/history">истории кошелька</Link>.</p></article>
      <article className="card"><h3>Заказы</h3><p>Оплатите корзину листиками. Адрес выдачи указан в <Link href="/orders">заказе</Link>. При получении покажите QR-код студента.</p></article>
    </div>
    <Link className="btn btn--soft mt-4" href="/support">Поддержка</Link>
  </Page>;
}
