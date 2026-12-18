"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowDownLeft, Bell, FileText, Leaf, Lock, QrCode, Send } from "lucide-react";
import { money, short, walletApi } from "@/lib/student-wallet";
import { Copy, State, useStudent } from "@/components/wallet/common";
import { Transactions } from "@/components/wallet/transactions";

export default function WalletPage() {
  const { address, name } = useStudent();
  const query = useQuery({ queryKey: ["dashboard", address], queryFn: ({ signal }) => walletApi.dashboard(signal), refetchInterval: 30000 });
  if (!query.data) return <State error={query.error} retry={query.refetch} />;
  const { wallet, transactions, events, pending_reports: reports } = query.data;
  const upcoming = [...events].sort((a,b) => Date.parse(a.starts_at) - Date.parse(b.starts_at))[0];
  const eventUrl = upcoming ? "/events/" + upcoming.id : "/events";
  const eventDate = upcoming && new Date(upcoming.starts_at).toLocaleString("ru-RU", { timeZone: "Asia/Yekaterinburg" });
  const pending = reports[0];
  return <div className="container">
    <div className="page-head"><div><h1>Кошелёк</h1>
      <p className="page-head__sub muted">Привет, {name.split(" ")[0]}! Здесь видно, сколько PSH доступно и за что они начислены.</p>
    </div><a className="btn-icon bell" href="/inbox" aria-label="Уведомления"><Bell className="icon" /></a></div>
    <div className="split split--even">
      <div className="col gap-4">
        <div className="psh-card">
          <div className="psh-card__pattern" aria-hidden="true" />
          <div className="psh-card__row">
            <div className="psh-card__brand"><img src="/assets/mascot/leaf-white1.png" alt="" /> Пшик</div>
            {!wallet.active && <span className="badge badge--err">Участие приостановлено</span>}
          </div>
          <div className="psh-card__label">Доступно сейчас</div>
          <div className="psh-card__amount" data-testid="balance">{wallet.available.toLocaleString("ru-RU")} <small>PSH</small></div>
          <div className="psh-card__foot"><div>
            <div className="psh-card__chip"><Lock className="icon icon--sm" /> Резерв {money(wallet.reserved)}</div>
            <div className="micro mt-2">Всего {money(wallet.total)} · {short(address)}</div>
          </div><img className="psh-card__mascot" src="/assets/mascot/st-coins.webp" alt="" /></div>
        </div>
        <div className="balance-break">
          <div className="balance-item balance-item--accent">
            <div className="balance-item__label"><Leaf className="icon icon--sm" /> Доступно</div>
            <div className="balance-item__value">{money(wallet.available)}</div>
            <div className="balance-item__hint">на покупки, переводы</div>
          </div>
          <a className="balance-item" href="#reserve">
            <div className="balance-item__label"><Lock className="icon icon--sm" /> Резерв</div>
            <div className="balance-item__value">{money(wallet.reserved)}</div>
            <div className="balance-item__hint">подробнее о резерве</div>
          </a>
          <Copy className="balance-item wallet-id" value={address}>
            <span className="balance-item__label">ID кошелька · скопировать</span><code>{address}</code>
          </Copy>
        </div>
        <div className="quick-actions">
          <Link className="quick-action" href="/wallet/send"><Send className="icon" /><span>Перевести</span></Link>
          <Link className="quick-action" href="/wallet/receive"><ArrowDownLeft className="icon" /><span>Получить</span></Link>
          <Link className="quick-action quick-action--desk" href="/qr"><QrCode className="icon" /><span>Мой QR</span></Link>
          <Link className="quick-action" href="/wallet/history"><FileText className="icon" /><span>История</span></Link>
        </div>
        <Link className="now-card" href={pending ? "/events" : eventUrl}>
          <span className="now-card__pulse" aria-hidden="true" />
          <div className="grow"><h3>{pending?.title || upcoming?.title || "Ближайшие события с наградой"}</h3>
            <p className="small muted">{pending ? "Табель на проверке · предварительно " + money(pending.expected)
              : eventDate || "Запишитесь — и листики придут после подтверждения организатором"}</p></div>
          <span className="badge badge--green">{pending ? "На проверке" : upcoming ? "Вы записаны" : "Афиша"}</span>
        </Link>
        <div className="card card--glass">
          <div className="row-2 mb-4"><h3>Последние операции</h3>
            <Link className="small" style={{ color: "var(--yellow)" }} href="/wallet/history">Все операции</Link></div>
          {transactions.length ? <Transactions items={transactions} /> : <p className="muted small">Операций пока нет.</p>}
        </div>
      </div>
      <div className="split__aside">
        <div className="card card--glass" id="reserve">
          <h3 className="mb-2">Резерв · {money(wallet.reserved)}</h3>
          <p className="muted small">{wallet.reserved ? "Зарезервированные листики недоступны для перевода." : "Сейчас ничего не зарезервировано."}</p>
          <Link className="btn btn--soft btn--sm mt-3" href="/orders">Мои заказы</Link>
        </div>
        <div className="card card--glass"><h3 className="mb-2">Ожидается · {money(wallet.expected)}</h3>
          {reports.length ? reports.map(report => <div key={report.program} className="row-2 mt-2">
            <div>{report.title}<div className="small muted">На проверке</div></div><b>+{money(report.expected)}</b></div>) :
            <p className="muted small">Отметьте время после события — организатор подтвердит интервал, и начисление появится в истории.</p>}
        </div>
        <div className="card card--glass"><h3 className="mb-2">Ближайшая запись</h3>
          <p className="small">{upcoming ? upcoming.title + " · " + eventDate : "Вы пока никуда не записаны."}</p>
          <Link className="btn btn--soft btn--sm mt-3" href={eventUrl}>{upcoming ? "Открыть событие" : "Афиша"}</Link>
        </div>
      </div>
    </div>
  </div>;
}
