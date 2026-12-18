"use client";

import Link from "next/link";
import { Calendar, Sparkles, Store } from "lucide-react";
import { Hero, Events, Products } from "@/components/home";
import { Button } from "@/components/ui/button";

const steps = [
  ["Участвуй", "События, волонтёрство, мастер-классы. Организатор подтверждает твоё время."],
  ["Получай листики", "Ставка зависит от роли и указана в карточке мероприятия."],
  ["Используй листики", "Оплачивай товары в каталоге кампуса или переводи листики другим участникам."],
];

export default function HomeContent({ legacyOrigin }: { legacyOrigin: string }) {
  return <div className="page page-enter">
    <div className="container">
      <Hero />
      <div className="section-head" id="how"><h2><Sparkles className="icon" /> Как это работает</h2></div>
      <div className="steps">
        {steps.map(([title, text], i) => <div key={title} className="step-card">
          <span className="step-card__num">{i + 1}</span>
          <h3>{title}</h3><p className="muted">{text}</p>
        </div>)}
      </div>
      <div className="section-head"><h2><Calendar className="icon" /> Ближайшие события</h2>
        <Link href="/events">Вся афиша</Link></div>
      <div className="h-scroll" aria-live="polite"><Events origin={legacyOrigin} /></div>
      <div className="section-head"><h2><Store className="icon" /> Из каталога кампуса</h2>
        <Link href="/catalog">Весь каталог</Link></div>
      <div className="h-scroll" aria-live="polite"><Products origin={legacyOrigin} /></div>
      <div className="feedback mt-8">
        <img src="/assets/mascot/st-thumb.webp" alt="" width={72} />
        <div className="grow">
          <h3>«Пшик» — студенческий кошелёк ИРИТ–РТФ</h3>
          <p className="muted small">Вопросы и предложения — в поддержку. Слоган проекта: «Твой вклад виден».</p>
        </div>
        <Button asChild variant="secondary" size="sm"><Link href="/support">Поддержка</Link></Button>
      </div>
    </div>
  </div>;
}
