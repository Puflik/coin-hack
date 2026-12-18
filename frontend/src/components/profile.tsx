"use client";

import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { Bell, Box, ChevronRight, FileText, Info, LogOut, Shield } from "lucide-react";
import { useSession } from "@/hooks/use-session";
import { short, walletApi } from "@/lib/student-wallet";
import { forget, lock, signUnlink } from "@/lib/wallet";
import { logout } from "@/lib/auth";
import { useState } from "react";
import { request } from "@/lib/api";
import { Confirm, Login, Notice } from "./campus";
import { Copy, Row } from "./wallet/common";

const menu = [
  { href: "/orders", label: "Мои заказы", Icon: Box },
  { href: "/wallet/history", label: "История операций", Icon: FileText },
  { href: "/inbox", label: "Уведомления", Icon: Bell },
  { href: "/support", label: "Поддержка", Icon: Info },
  { href: "/about", label: "Как устроена сеть", Icon: Shield },
];

const endpoint = "v1/student/telegram";
const telegram = z.discriminatedUnion("linked", [z.object({ linked: z.literal(false) }),
  z.object({ linked: z.literal(true), suffix: z.string(), message: z.string() })]);

export function Profile({ origin }: { origin: string }) {
  const [leaving,setLeaving] = useState(false);
  const [failure,setFailure] = useState<unknown>();
  const session = useSession();
  const me = session.data;
  const cache = useQueryClient();
  const balance = useQuery({ queryKey: ["transfer-balance", me?.address], enabled: !!me,
    queryFn: ({ signal }) => walletApi.balance(signal) });
  const status = useQuery({ queryKey: ["telegram", me?.address], enabled: !!me,
    queryFn: ({ signal }) => request(endpoint, telegram, { signal }) });
  const tg = status.data;
  const wallet = balance.data;
  return <div className="page page-enter"><div className="container" style={{ maxWidth: 760 }}>
    {session.isPending ? "Загрузка…" : !me ? <Login /> : <>
      <div className="profile-head">
        <span className="avatar avatar--lg"><img src="/assets/mascot/st-love.webp" alt="" /></span>
        <div className="grow">
          <h1 style={{ fontSize: "var(--fs-h2)" }}>{me.name}</h1>
          <p className="muted small">{[me.group,me.login].filter(Boolean).join(" · ")}</p>
          {wallet && <span className={"badge " + (wallet.active ? "badge--ok" : "badge--err")}>
            {wallet.active ? "Допущен советом" : "Участие приостановлено"}</span>}
        </div>
      </div>
      <Link className="btn btn--primary mt-4" href="/qr">Мой QR-код</Link>
      {wallet && <div className="stats mt-6">
        {[["Доступно",wallet.available],["Резерв",wallet.reserved],["Заработано",wallet.earned]].map(([label,n]) =>
          <div className="stat" key={label}><div className="stat__label">{label}</div><div className="stat__value num">{n}</div></div>)}
      </div>}
      <Notice error={balance.error} retry={balance.refetch} />
      <dl className="card kv mt-6">
        <Row label="Адрес кошелька"><Copy className="linklike hash" value={me.address}>{short(me.address)}</Copy></Row>
        {me.memberId && <Row label="Номер участника">{short(me.memberId)}</Row>}
        <Row label="Сеть">Пшик · 734903</Row>
      </dl>
      <div className="menu-list mt-6">
        {menu.map(({ href, label, Icon }) => <Link key={href} href={href} className="menu-item">
          <Icon className="icon" /><span className="grow">{label}</span><ChevronRight className="icon" />
        </Link>)}
      </div>
      <div className="card mt-4">
        {tg?.linked ? <>
          <p>Telegram подключён · ID …{tg.suffix}</p>
          <details><summary>Отвязать Telegram</summary>
            <p className="small">Доступ через бота отключится. Потребуется повторный вход в кошелёк.</p>
            <Confirm address={me.address} label="Подписать и отвязать" action={async () => {
              const signature = await signUnlink(me.address, origin, tg.message);
              await request(endpoint + "/unlink", telegram, { method: "POST", body: { signature } });
              lock();
              cache.clear();
              location.replace("/login");
            }} />
          </details>
        </> : tg ? <a href="/telegram/login" className="btn btn--soft">Подключить Telegram</a> : status.isPending ? "Проверяем Telegram…" :
          <Notice error={status.error} retry={status.refetch} />}
      </div>
      <button className="btn btn--soft mt-4" disabled={leaving} onClick={async () => {
        setLeaving(true);
        try {
          await logout();
          if (me.login) forget(me.address);
          else lock();
          cache.clear();
          location.replace("/");
        } catch (error) { setFailure(error); setLeaving(false); }
      }}><LogOut size={18} /> Выйти из аккаунта</button>
      <Notice error={failure} />
    </>}
  </div></div>;
}
