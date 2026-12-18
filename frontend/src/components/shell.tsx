"use client";

import { ArbiterButton } from "./arbiter";
import { useSession } from "@/hooks/use-session";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useLayoutEffect } from "react";
import Link from "next/link";
import { KeyRound, Bell, Calendar, ChevronRight, Store, User, Wallet } from "lucide-react";
import { Button } from "./ui/button";
import { Skeleton } from "./ui/skeleton";

const links = [
  { path: "wallet", label: "Кошелёк", Icon: Wallet },
  { path: "events", label: "События", Icon: Calendar },
  { path: "catalog", label: "Каталог", Icon: Store },
  { path: "profile", label: "Профиль", Icon: User },
];

export function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  return path === "/admin" || path.startsWith("/admin/") ? children : <StudentShell>{children}</StudentShell>;
}

function StudentShell({children}: {children: React.ReactNode}) {
  const router = useRouter();
  const { data: me, isPending } = useSession();
  const pathname = usePathname();
  const wallet = pathname === "/wallet" || pathname.startsWith("/wallet/");
  useLayoutEffect(() => {
    document.body.classList.toggle("page--wallet", wallet);
  }, [wallet]);
  const guestOnlyRedirect = !me && (wallet || pathname === "/profile");
  useEffect(() => {
    if (!isPending && guestOnlyRedirect) router.replace("/");
  }, [guestOnlyRedirect, isPending, router]);
  if (guestOnlyRedirect) return null;
  const tabs = me ? links : links.slice(1,3);
  const destination = (path: string) => path === "profile" ? "/profile" : "/" + path;
  const active = pathname.startsWith("/orders") ? "catalog" : pathname.split("/")[1];
  const logo = <img src="/assets/mascot/leaf-green.png" alt="" />;
  const avatar = <span className="avatar">{logo}</span>;
  return <div className="app">
    <aside className="rail">
      <a className="rail__logo" href="/">{logo}<span className="rail__word">Пшик<small>ИРИТ–РТФ</small></span></a>
      <nav className="rail__nav" aria-label="Основные разделы">
        {tabs.filter(item => item.path !== "profile").map(({ path, label, Icon }) =>
          <Link prefetch={false} key={path} className={active === path ? "nav-item nav-item--active" : "nav-item"} href={destination(path)}><Icon className="icon" /> {label}</Link>)}
      </nav>
      <div className="rail__foot">
        {isPending ? <Skeleton className="h-12" /> : me ? <>
          <a className="nav-item bell" href={"/inbox"}><Bell className="icon" /> Уведомления</a>
          <Link className="rail__profile" href="/profile">{avatar}
            <span className="grow"><b className="small">{me.name}</b>
              <span className="micro block opacity-70">{me.group || "ИРИТ–РТФ"}</span>
            </span><ChevronRight className="icon icon--sm" />
          </Link>
        </> : <><Link className="nav-item" href="/login"><KeyRound className="icon" /> Войти</Link>
          <Button asChild className="btn--block"><Link href="/join">
          <Wallet className="icon icon--sm" /> Открыть кошелёк</Link></Button></>}
      </div>
    </aside>
    <div className="main">
      <header className="topbar">
        <a className="topbar__logo" href="/">{logo} Пшик</a><span className="spacer" />
        {isPending ? <Skeleton className="h-9 w-20" /> : me ? <>
          {!wallet && <a className="btn-icon bell" href={"/inbox"} aria-label="Уведомления"><Bell className="icon" /></a>}
          <Link href="/profile" aria-label="Профиль">{avatar}</Link>
        </> : <Button asChild size="sm"><Link href="/login">Войти</Link></Button>}
      </header>
      <main id="app" tabIndex={-1}>{children}</main>
      <footer className="site-foot"><div className="container small muted">
        «Пшик» · учебная сеть ИРИТ–РТФ УрФУ · листики не имеют денежной стоимости ·{" "}
        <a href={"/about"}>Как устроена сеть</a>
      </div></footer>
    </div>
    {["/", "/wallet", "/profile"].includes(pathname) && <ArbiterButton key={pathname} />}
    <nav className="tabbar" aria-label="Основные разделы">
      {tabs.map(({ path, label, Icon }) => <Link prefetch={false} key={path} className={active === path ? "tab-item tab-item--active" : "tab-item"} href={destination(path)}>
        <Icon className="icon" /><span>{label}</span></Link>)}
    </nav>
  </div>;
}
