"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { money } from "@/lib/student-wallet";
import { Page, Notice } from "@/components/campus";

const categories = { all: "Все", canteen: "Столовая", shops: "Магазины", services: "Клубы и услуги" };

export default function Catalog() {
  const [filter, setFilter] = useState("all");
  const query = useQuery({ queryKey: ["products"], queryFn: ({ signal }) => api.products(signal) });
  const products = query.data?.filter(p => filter === "all" || p.category === filter);
  return <Page title="Каталог кампуса" shop>
    <div className="chips mb-3" role="group" aria-label="Категории">
      {Object.entries(categories).map(([id, name]) =>
        <button key={id} className={id === filter ? "chip chip--active" : "chip"}
          aria-pressed={id === filter} onClick={() => setFilter(id)}>{name}</button>)}
    </div>
    {query.isPending ? "Загрузка…" : query.error ? <Notice error={query.error} retry={query.refetch} /> :
      products?.length ? <div className="product-grid">
        {products.map(p => <Link key={p.id} href={"/catalog/" + p.id} className={p.stock ? "product-card" : "product-card product-card--sold"}>
          {p.photo_url && <img className="product-card__img" src={p.photo_url.startsWith("/") ? "/legacy" + p.photo_url : p.photo_url} alt="" />}
          <span className="product-card__title">{p.title}</span>
          <span className="product-card__price">{money(p.price_psh)}</span>
          <span><span className={p.stock ? "badge badge--outline" : "badge badge--err"}>
            {p.stock ? "В наличии " + p.stock : "Закончился"}</span></span>
        </Link>)}
      </div> : <p className="card">Товаров в этой категории пока нет.</p>}
  </Page>;
}
