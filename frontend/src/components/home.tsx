"use client";

import { useSession } from "@/hooks/use-legacy-base";
import Link from "next/link";
import { Leaf, Wallet } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { Button } from "./ui/button";
import { Skeleton } from "./ui/skeleton";

export function Hero() {
  const session = useSession();
  const wallet = useQuery({
    queryKey: ["wallet", session.data?.address],
    enabled: !!session.data,
    queryFn: ({ signal }) => api.wallet(signal),
  });
  const balance = wallet.data;
  return <section className="hero">
    <div className="hero__leafs" aria-hidden="true">
      {["st-wave.webp", "leaf-green.png", "st-sparkle.webp"].map((src, index) =>
        <img key={src} className={"hero__leaf hero__leaf--" + (index + 1)} src={"/assets/mascot/" + src} alt="" />)}
    </div>
    <div className="hero__inner">
      {balance && <div className="hero__balance"><Leaf className="icon icon--sm" />
        Доступно {balance.available.toLocaleString("ru-RU")} PSH · резерв {balance.reserved.toLocaleString("ru-RU")}
      </div>}
      <h1 className="hero__slogan">Твой вклад <em>виден</em></h1>
      <p className="hero__text">За подтверждённое участие в жизни института ты получаешь листики — PSH.
        Плати ими в каталоге кампуса и переводи друзьям.</p>
      <div className="hero__actions">
        {session.isPending ? <Skeleton className="h-12 w-52" /> :
          <Button asChild><Link href={session.data ? "/wallet" : "/join"}>
            <Wallet className="icon" /> {session.data ? "Мой кошелёк" : "Открыть кошелёк"}
          </Link></Button>}
        <Button asChild variant="ghost"><Link href="#how">Как это работает</Link></Button>
      </div>
      {(session.isError || wallet.isError) && <Retry reload={() => session.isError ? session.refetch() : wallet.refetch()} />}
      <p className="hero__note mt-4">Закрытая сеть ИРИТ–РТФ УрФУ · 1 PSH = 1 листик</p>
    </div>
  </section>;
}

function Retry({ reload }: { reload: () => void }) {
  return <div role="alert" className="flex items-center gap-3 text-destructive">
    Не удалось загрузить данные.
    <Button size="sm" variant="secondary" onClick={() => reload()}>Повторить</Button>
  </div>;
}

function CardsLoading() {
  return <Skeleton className="h-32 w-64" role="status" aria-label="Загрузка" />;
}

export function Events({ origin }: { origin: string }) {
  const query = useQuery({ queryKey: ["events"], queryFn: ({ signal }) => api.events(signal) });
  if (query.isPending) return <CardsLoading />;
  if (query.isError) return <Retry reload={query.refetch} />;
  const events = query.data.filter(event => Date.parse(event.ends_at) > Date.now())
    .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at)).slice(0, 3);
  if (!events.length) return <p className="muted">Предстоящих событий пока нет.</p>;
  return events.map(event => {
    const href = "/events/" + event.id;
    return <article className="card" key={event.id}>
      {event.photo_url && <img className="w-full max-h-56 rounded-lg object-cover" loading="lazy"
        src={new URL(event.photo_url, origin).href} alt="" />}
      <h3><Link href={href}>{event.title}</Link></h3>
      <p>{new Date(event.starts_at).toLocaleString("ru-RU")} · {event.location}</p>
      {event.chain_program_id != null && <p className="small">С наградой PSH</p>}
      <Button asChild variant="secondary" size="sm"><Link href={href}>Подробнее</Link></Button>
    </article>;
  });
}

export function Products({ origin }: { origin: string }) {
  const query = useQuery({ queryKey: ["products"], queryFn: ({ signal }) => api.products(signal) });
  if (query.isPending) return <CardsLoading />;
  if (query.isError) return <Retry reload={query.refetch} />;
  const products = query.data.filter(product => product.stock > 0).slice(0, 4);
  if (!products.length) return <p className="muted">Товаров пока нет.</p>;
  return products.map(product =>
    <Link key={product.id} className="product-card" href={"/catalog/" + product.id}>
      {product.photo_url && <img className="product-card__img" src={new URL(product.photo_url, origin).href} alt="" loading="lazy" />}
      <span className="product-card__title">{product.title}</span>
      <span className="product-card__price">{product.price_psh.toLocaleString("ru-RU")} PSH</span>
      <span><span className="badge badge--outline">В наличии {product.stock}</span></span>
    </Link>);
}
