"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, ChevronLeft, ChevronRight } from "lucide-react";
import { z } from "zod";
import { useSession } from "@/hooks/use-session";
import { request } from "@/lib/api";
import { Button } from "@/components/ui/button";
import "./landing.css";

const features = [
  [
    "calendar",
    "Условия заранее",
    "До события видно, сколько листиков можно получить и как подтвердить участие.",
  ],
  ["coin", "Понятные начисления", "После события можно проверить дату, сумму и основание начисления."],
  [
    "support",
    "Помощь рядом",
    "Если возникла ошибка, напиши арбитру в чате и следи за решением в разделе «Мои обращения».",
  ],
  ["bag", "Свой магазин", "Выбирай доступные поощрения и смотри их стоимость в листиках."],
  ["people", "Участие для всех", "Открытые мероприятия доступны студентам с любым балансом."],
];
const steps = [
  ["Регистрация", "Создай кошелёк в «Пшик-коине»", "/join"],
  ["Запись", "Выбери событие и свою роль", "/events"],
  ["Участие", "Посети мероприятие и заполни табель", "/events"],
  ["Награда", "Получи листики за участие", "/wallet"],
  ["Магазин", "Потрать листики на мерч УрФУ", "/catalog"],
];
const questions = [
  [
    "Что такое листики?",
    "Листики — это учебные монеты PSH. Их начисляют за участие в мероприятиях ИРИТ-РТФ. Обменять их на рубли нельзя.",
  ],
  [
    "Как подать обращение, если не начислили листики?",
    "Открой поддержку, выбери тему «Начисление за мероприятие», укажи событие и опиши ситуацию. Результат появится в разделе «Мои обращения».",
  ],
  [
    "Где посмотреть, сколько листиков можно получить за мероприятие и на каких условиях?",
    "Открой событие в афише. В карточке указаны роли, ставки и правила участия. У некоторых мероприятий нет вознаграждения.",
  ],
  [
    "Как подтвердить участие в мероприятии?",
    "В карточке мероприятия укажи в табеле время начала и окончания участия по каждому дню. Подпиши табель и отправь его организатору на проверку.",
  ],
  [
    "Что делать, если начислили неправильное количество листиков?",
    "Сверь время в табеле и ставку своей роли с квитанцией в истории кошелька. Если сумма отличается, отправь обращение арбитру и укажи, за какой день расходятся данные.",
  ],
  [
    "На что можно потратить листики?",
    "Выбери товары в каталоге кампуса, добавь их в корзину и оплати заказ листиками. Место выдачи указано в заказе.",
  ],
];

const foliage = {
  hero: [
    [92, 16, 0],
    [61, 17, -30],
    [86, 35, 45],
    [77, 27, -55],
    [85, 10, 120],
    [93.5, 38, 90],
  ],
  pale: [
    [5, 25, 180],
    [40, 24, 153],
    [12, 9, -139],
    [23, 16, 129],
    [13, 30, -57],
    [4, 7, -90],
  ],
  end: [
    [61, 13, 141],
    [83.5, 13, -174],
    [94, 7, 86],
    [92, 40, -99],
    [75.5, 24, -129],
    [70, 58, -129],
    [64, 84, -70],
    [87, 62, 7],
    [79, 73, 43],
    [89, 86, 115],
    [84, 44, -155],
  ],
};
function Leaves({ kind }: { kind: keyof typeof foliage }) {
  return (
    <div aria-hidden className={"lp-leaves lp-" + kind + "-leaves"}>
      {foliage[kind].map(([x, y, a], i) => {
        const index = kind === "end" && i === 5 ? 5 : kind === "end" && i > 5 ? i : i + 1;
        return (
          <img
            key={i}
            alt=""
            src={"/landing/" + kind + "-" + index + ".svg"}
            style={{ left: x + "%", top: y + "%", transform: "translate(-50%,-50%) rotate(" + a + "deg)" }}
          />
        );
      })}
    </div>
  );
}

function Benefits() {
  const track = useRef<HTMLUListElement>(null);
  const [edges, setEdges] = useState([true, false]);
  useEffect(() => {
    const el = track.current!;
    const update = () => setEdges([el.scrollLeft < 2, el.scrollLeft + el.clientWidth >= el.scrollWidth - 2]);
    const observer = new ResizeObserver(update);
    observer.observe(el);
    el.addEventListener("scroll", update);
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, []);
  return (
    <section className="lp-benefits" aria-label="Преимущества">
      <h2>Всё прозрачно и удобно</h2>
      <ul ref={track} tabIndex={0}>
        {features.map(([img, title, desc]) => (
          <li key={img}>
            <div className="lp-icon">
              {img === "people" ? (
                <span className="lp-people" aria-hidden>
                  {["person", "center", "person"].map((p, i) => (
                    <i key={i}>
                      <img src={"/landing/" + p + ".svg"} alt="" />
                    </i>
                  ))}
                </span>
              ) : (
                <img src={"/landing/" + img + ".png"} alt="" />
              )}
            </div>
            <h3>{title}</h3>
            <p>{desc}</p>
          </li>
        ))}
      </ul>
      {[ChevronLeft, ChevronRight].map((Icon, i) => (
        <button
          type="button"
          className="lp-nav"
          key={i}
          disabled={edges[i]}
          aria-label={i ? "Следующие преимущества" : "Предыдущие преимущества"}
          onClick={() => {
            const el = track.current!;
            el.scrollBy({
              left: (i ? 1 : -1) * el.clientWidth,
              behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
            });
          }}
        >
          <Icon />
        </button>
      ))}
    </section>
  );
}

export default function HomeContent() {
  const address = useSession().data?.address;
  const [offer, setOffer] = useState("");
  useEffect(() => {
    if (!address) return;
    try {
      if (sessionStorage.getItem("offer-telegram")?.toLowerCase() !== address.toLowerCase()) return;
    } catch {
      return;
    }
    const controller = new AbortController();
    request("v1/student/telegram", z.object({ linked: z.boolean() }), { signal: controller.signal })
      .then(({ linked }) => {
        if (controller.signal.aborted) return;
        if (!linked) setOffer(address);
        sessionStorage.removeItem("offer-telegram");
      })
      .catch(() => {});
    return () => controller.abort();
  }, [address]);

  const modal = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (offer && offer === address) modal.current?.showModal();
  }, [offer, address]);
  const telegram = (
    <Button className="lp-yellow" onClick={() => modal.current?.showModal()}>
      {address ? "Подключить Telegram" : "Войти через Telegram"}
    </Button>
  );
  const actions = (
    <div className="lp-actions">
      <Button asChild className="lp-yellow">
        <Link href={address ? "/events" : "/login"}>{address ? "К событиям" : "Войти на сайт"}</Link>
      </Button>
      {telegram}
    </div>
  );
  return (
    <div className="landing page-enter">
      <section className="lp-hero">
        <Leaves kind="hero" />
        <img
          className="lp-campus"
          src="/landing/campus.png"
          alt="Пшик у главного корпуса УрФУ"
          fetchPriority="high"
        />
        <h1>
          <span>5</span> шагов от
          <br />
          регистрации
          <br />
          до мерча
        </h1>
        <p>Участвуй в событиях ИРИТ-РТФ, зарабатывай пшик-коины и трать листочки на мерч УрФУ</p>
        {actions}
      </section>
      <section className="lp-intro">
        <Leaves kind="pale" />
        <Leaves kind="hero" />
        <h2>
          В «Пшик-коине»
          <br />
          коины — это листики
          <span className="lp-fan" aria-hidden>
            {[1, 2, 3].map((i) => (
              <img key={i} alt="" src={"/landing/fan-" + i + ".svg"} />
            ))}
          </span>
        </h2>
        <Button asChild className="lp-yellow">
          <Link href="/about">
            Узнать больше <ArrowUpRight size="1em" />
          </Link>
        </Button>
      </section>
      <Benefits />
      <section className="lp-telegram">
        <h2>
          Следи за балансом
          <br />в Telegram
        </h2>
        <p>Удобный чат-бот, в котором всегда можно проверить баланс, историю операций и подать обращение.</p>
        {telegram}
        <img className="lp-juggler" src="/landing/juggler.png" alt="" />
        <img className="lp-phone" src="/landing/phone.png" alt="Меню бота Пшик в Telegram" />
      </section>
      <section className="lp-steps" id="how">
        <h2>Как это работает</h2>
        <ol>
          {steps.map(([title, desc, href], i) => (
            <li key={title}>
              <Link href={i === 0 && address ? "/profile" : i === 3 && !address ? "/login" : href}>
                <span>{i + 1}</span>
                <h3>{title}</h3>
                <p>{desc}</p>
              </Link>
            </li>
          ))}
        </ol>
      </section>
      <section className="lp-faq">
        <h2>Отвечаем на вопросы</h2>
        <div>
          {questions.map(([q, a]) => (
            <details key={q}>
              <summary>
                {q}
                <img src="/landing/arrow.png" alt="" />
              </summary>
              <p>{a}</p>
            </details>
          ))}
        </div>
      </section>
      <section className="lp-end">
        <Leaves kind="end" />
        <h2>
          Пора вспомнить детство
          <br />и расплачиваться листочками
        </h2>
        {actions}
      </section>
      <dialog ref={modal} className="lp-dialog" aria-labelledby="tg-title" onClose={() => setOffer("")}>
        <h2 id="tg-title">
          {address ? "Вы также можете подключить Telegram" : "Чтобы подключить Telegram, войдите на сайт"}
        </h2>
        <a href={address ? "/telegram/login" : "/login"}>{address ? "Привязать" : "Войти на сайт"}</a>
        <span>или</span>
        <button onClick={() => modal.current?.close()}>Добавить позже</button>
      </dialog>
    </div>
  );
}
