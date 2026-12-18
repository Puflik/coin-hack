"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, ChevronRight, Lock } from "lucide-react";
import { getAddress, isAddress } from "ethers";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Back, Row, State, useStudent } from "@/components/wallet/common";
import { useDeviceAddress } from "@/hooks/use-legacy-base";
import { Button } from "@/components/ui/button";
import { unlocked, unlock } from "@/lib/wallet";
import { walletApi, money, short, type Balance, type PreparedTransfer } from "@/lib/student-wallet";
import { pendingTransfer, prepareTransfer, signTransfer, submitTransfer } from "@/lib/transfer";
import { ApiError } from "@/lib/api";

export default function Send() {
  const { address } = useStudent();
  const query = useQuery({ queryKey: ["transfer-balance", address], queryFn: ({ signal }) => walletApi.balance(signal) });
  if (!query.data) return <State error={query.error} retry={query.refetch} />;
  return <div className="container" style={{ maxWidth: 560 }}>
    <Back /><div className="card card--glass"><Transfer wallet={query.data} /></div>
  </div>;
}

function Transfer({ wallet }: { wallet: Balance }) {
  const { address } = useStudent();
  const device = useDeviceAddress();
  const initial = useSearchParams().get("to")?.trim() || "";
  const cache = useQueryClient();
  const own = getAddress(address);
  const [to, setTo] = useState(isAddress(initial) && getAddress(initial) !== own ? getAddress(initial) : "");
  const [manual, setManual] = useState(initial);
  const [amount, setAmount] = useState("5");
  const [tx, setTx] = useState<PreparedTransfer>();
  const [pending, setPending] = useState<ReturnType<typeof pendingTransfer>>(null);
  const [sent, setSent] = useState<ReturnType<typeof pendingTransfer>>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [locked, setLocked] = useState(true);
  const peers = wallet.peers.filter(p => getAddress(p.address) !== own);
  const recipient = peers.find(p => getAddress(p.address) === to);
  const value = Number(amount);

  useEffect(() => {
    const sync = () => {
      setLocked(!unlocked(address));
      try { setPending(pendingTransfer(address)); }
      catch { setError("Не удалось прочитать сохранённую операцию. Проверьте историю."); }
    };
    sync();
    window.addEventListener("wallet-change", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("wallet-change", sync);
      window.removeEventListener("storage", sync);
    };
  }, [address]);

  function choose(input: string) {
    if (!isAddress(input.trim())) return setError("Проверьте адрес получателя.");
    const target = getAddress(input.trim());
    if (target === own) return setError("Укажите другой кошелёк.");
    setError("");
    setTo(target);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (running.current) return;
    if (!to && !pending) return choose(manual);
    running.current = true;
    setBusy(true);
    setError("");
    try {
      if (!pending) {
        if (!/^[0-9]+$/.test(amount) || !Number.isSafeInteger(value) || value < 1)
          throw new Error("Введите целое число от 1 PSH.");
        if (value > wallet.available) throw new Error("Недостаточно доступных листиков.");
        if (!tx) {
          setTx(await prepareTransfer(to, value));
          return;
        }
        if (!unlocked(address)) {
          const form = event.currentTarget;
          const password = String(new FormData(form).get("password") || "");
          form.reset();
          await unlock(address, password);
        }
        await signTransfer(address, tx);
      }
      const result = await submitTransfer(address);
      setSent(result);
      for (const name of ["wallet", "dashboard", "transfer-balance", "history"]) {
        void cache.invalidateQueries({ queryKey: [name, address] });
      }
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 422) {
        setTx(undefined);
        void cache.invalidateQueries({ queryKey: ["transfer-balance", address] });
      }
      setError(reason instanceof ApiError && reason.status === 401 ? "Сессия истекла. Войдите заново."
        : reason instanceof Error && (reason.constructor === Error || reason instanceof ApiError)
          ? reason.message : "Не удалось получить ответ сервера. Проверьте историю операций.");
    } finally {
      running.current = false;
      setBusy(false);
      try { setPending(pendingTransfer(address)); } catch { setError("Проверьте историю операций."); }
    }
  }

  if (sent) return <>
    <img className="mx-auto" src="/assets/mascot/st-thumb.webp" width={90} alt="" />
    <h2>Перевод выполнен</h2>
    <p className="mt-2">{money(sent.amount)} · {short(sent.to)}</p>
    <p className="micro break-all mt-2">{sent.hash}</p>
    <Button asChild className="btn--block mt-4"><Link href="/wallet/history">Открыть историю</Link></Button>
  </>;
  if (!pending && (!device || getAddress(device) !== own)) return <>
    <h2>Нужен ключ кошелька</h2><p className="mt-2">Войдите на этом сайте по логину или восстановите ключ из файла.</p>
    <Button asChild className="mt-4"><Link href="/login">Войти</Link></Button>
    <Link className="btn btn--soft mt-4" href="/join">Восстановить</Link>
  </>;
  return <form method="post" onSubmit={submit}>
    {pending ? <>
      <h2>Проверить отправку</h2>
      <p className="mt-3 break-all">{money(pending.amount)} · {pending.to}</p>
      <p className="muted mt-2">Подтверждение не получено. Повтор отправит ту же подписанную операцию.</p>
      <Button className="btn--block mt-4" disabled={busy}>Повторить отправку</Button>
      <Link className="breadcrumb mt-3" href="/wallet/history">Проверить историю</Link>
    </> : !to ? <>
      <h2>Кому переводим?</h2>
      <p className="muted mt-2">Переводы доступны только участникам закрытой сети.</p>
      <Link className="btn btn--soft btn--sm mt-3" href="/wallet/scan">Сканировать QR адреса</Link>
      <div className="list mt-4">{peers.map(p =>
        <button key={p.address} type="button" className="tx-row" disabled={!p.active} onClick={() => choose(p.address)}>
          <span className="avatar"><img src="/assets/mascot/leaf-green.png" alt="" /></span>
          <span className="grow"><span className="tx-row__title">{p.name}</span>
            <span className="tx-row__meta">{p.group} · {p.active ? "допущен(а)" : "участие приостановлено"} · {short(p.address)}</span>
          </span><ChevronRight className="icon" />
        </button>)}</div>
      <div className="card card--glass mt-6"><h3>Адрес вручную</h3>
        <div className="row gap-3 mt-3 wrap">
          <input className="input grow" aria-label="Адрес получателя" placeholder="0x…" value={manual}
            autoComplete="off" spellCheck={false} onChange={e => setManual(e.target.value)} />
          <Button variant="secondary" size="sm">Продолжить</Button>
        </div>
      </div>
    </> : !tx ? <>
      <button type="button" className="breadcrumb" disabled={busy} onClick={() => { setTo(""); setError(""); }}>
        <ArrowLeft className="icon icon--sm" /> Назад</button>
      <h2>Сумма перевода</h2>
      <p className="muted mt-2">Получатель · {recipient?.name} {short(to)}</p>
      <div className="field mt-6">
        <input className="input input--big num" inputMode="numeric" aria-label="Сумма в PSH" value={amount}
          disabled={busy} onChange={e => setAmount(e.target.value)} />
        <div className="field__hint">Доступно {money(wallet.available)} · целые листики, минимум 1 PSH</div>
      </div>
      <div className="row gap-2 wrap mt-4">
        {[5,10,20,50].map(n => <button key={n} type="button" className="chip" disabled={busy || n > wallet.available}
          onClick={() => setAmount(String(n))}>{money(n)}</button>)}
        <button type="button" className="chip" disabled={busy} onClick={() => setAmount(String(wallet.available))}>Всё</button>
      </div>
      <Button className="btn--block mt-8" disabled={busy}>Проверить перевод</Button>
    </> : <>
      <h2>Проверьте перевод</h2>
      <dl className="kv mt-4">
        {recipient && <Row label="Получатель">{recipient.name}</Row>}
        <Row label="Адрес"><code className="hash">{to}</code></Row>
        <Row label="Сумма">{money(value)}</Row>
        <Row label="Комиссия">0 PSH</Row>
        <Row label="После перевода">{money(wallet.available - value)}</Row>
      </dl>
      {locked && <label className="field mt-4">Пароль кошелька
        <input name="password" className="input" type="password" required autoComplete="current-password" />
      </label>}
      <Button className="btn--block mt-6" disabled={busy}><Lock className="icon" /> Подписать и отправить</Button>
      <Button type="button" className="btn--block mt-3" variant="ghost" disabled={busy}
        onClick={() => { setTx(undefined); setError(""); }}>Изменить</Button>
    </>}
    {error && <p className="mt-4" role="alert">{error}</p>}
  </form>;
}
