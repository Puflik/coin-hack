"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { useSession } from "@/hooks/use-legacy-base";
import { ApiError } from "@/lib/api";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";

const Student = createContext({ address: "", name: "" });
export const useStudent = () => useContext(Student);

export function WalletProvider({ children }: { children: ReactNode }) {
  const session = useSession();
  const me = session.data;
  return <div className="page page-enter">
    {me ? <Student.Provider key={me.address} value={me}>{children}</Student.Provider>
      : <State error={session.error} retry={session.refetch} login={!session.isPending && !session.isError} />}
  </div>;
}

export function State({ error, retry, login }: { error: Error | null; retry: () => void; login?: boolean }) {
  const expired = login || (error instanceof ApiError && error.status === 401);
  const missing = error instanceof ApiError && error.status === 404;
  return <div className="container">
    {expired ? <div className="empty"><h2>Войдите в кошелёк</h2>
      <Button asChild><Link href="/login">Войти</Link></Button><Link href="/join">Создать кошелёк</Link></div> :
      missing ? <div className="empty"><h2>Операция не найдена</h2><Back history /></div> :
      error ? <div className="empty" role="alert">Не удалось загрузить данные.
        <Button onClick={() => retry()}>Повторить</Button></div> :
      <Skeleton className="h-64 w-full opacity-20" role="status" aria-label="Загрузка кошелька" />}
  </div>;
}

export function Back({ history }: { history?: boolean }) {
  return <Link className="breadcrumb" href={history ? "/wallet/history" : "/wallet"}>
    <ArrowLeft className="icon icon--sm" />{history ? "История" : "Кошелёк"}
  </Link>;
}

export function Copy({ value, children, className }: { value: string; children: ReactNode; className: string }) {
  const [notice, setNotice] = useState("");
  async function copy() {
    try { await navigator.clipboard.writeText(value); setNotice("Скопировано"); }
    catch { setNotice("Скопируйте вручную"); }
    setTimeout(() => setNotice(""), 2200);
  }
  return <button type="button" className={className} title="Скопировать" onClick={copy}>
    {children}<span className="micro block" aria-live="polite">{notice}</span>
  </button>;
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return <div className="kv-row"><dt>{label}</dt><dd className="break-all">{children}</dd></div>;
}
