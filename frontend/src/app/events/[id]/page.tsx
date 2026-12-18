"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Page, Photo, Login, Notice, Confirm } from "@/components/campus";
import { useSession } from "@/hooks/use-session";
import { eventsApi, type EventDetails } from "@/lib/campus";
import { date, money } from "@/lib/student-wallet";

const format = (iso: string) => date(Date.parse(iso) / 1000);
const inputTime = (time: number) => new Date((time + 5 * 3600) * 1000).toISOString().slice(11, 16);
const statuses: Record<string,string> = { pending: "На проверке", paid: "Начислено", rejected: "Отклонён", review: "На ручной проверке" };

export default function EventPage() {
  const { id } = useParams<{ id: string }>();
  const session = useSession();
  const address = session.data?.address;
  const query = useQuery({ queryKey: ["event", id, address], enabled: !session.isPending,
    queryFn: ({ signal }) => eventsApi.get(id, !!address, signal) });
  const item = query.data;
  return <Page title="Мероприятие">
    <Link href="/events" className="breadcrumb">← К событиям</Link>
    {query.isPending ? "Загрузка…" : !item ? <Notice error={query.error} retry={query.refetch} /> :
      <article className="card">
        <Photo url={item.photo_url} /><h2>{item.title}</h2>
        <p className="mt-2">{item.description}</p><p>{item.location} · {item.organizer}</p>
        <p>{format(item.starts_at)} — {format(item.ends_at)} · Екатеринбург</p>
        <p className="small muted">{item.rules}</p>
        {item.roles.map(role => <div key={role.position} className="kv-row">
          <b>{role.name}</b><span>Свободно {role.available} из {role.seats} · {money(role.rate_psh)}/ч</span></div>)}
        {item.program_budget && <p className="small mt-3">Резерв программы · {money(item.program_budget.remaining)} из {money(item.program_budget.reserved)}</p>}
        <Enrollment key={address + id} item={item} address={address} />
      </article>}
  </Page>;
}

function Enrollment({ item, address }: { item: EventDetails; address?: string }) {
  const cache = useQueryClient();
  async function refresh() {
    await Promise.all(["event", "events", "enrollments", "dashboard", "wallet"].map(name =>
      cache.invalidateQueries({ queryKey: [name] })));
  }
  const current = item.enrollment;
  const available = item.roles.filter(role => role.available > 0);
  const funded = item.chain_program_id != null;
  if (!current || !address) {
    if (!item.enrollment_open || !available.length) return <p className="mt-4">{item.enrollment_open ? "Свободных мест нет." : "Запись закрыта."}</p>;
    if (!address) return <Login />;
    return <Confirm address={address} sign={funded} label={funded ? "Подписать и записаться" : "Записаться"}
      action={async form => {
        await eventsApi.enroll(address, item, Number(form.get("role")));
        await refresh();
      }}>
      <label className="field">Роль<select className="input" name="role">
        {available.map(role => <option key={role.position} value={role.position}>{role.name} · {money(role.rate_psh)}/ч</option>)}
      </select></label>
    </Confirm>;
  }
  const role = item.roles.find(role => role.position === current.role);
  const report = current.report;
  const sessions = item.sessions.filter(s => s.start * 1000 < Date.now());
  return <div className="mt-4">
    <h3>Вы записаны · {role?.name}</h3>
    {current.checked_in_at ? <p>Присутствие отмечено · {format(current.checked_in_at)}</p> :
      <Link href="/qr" className="btn btn--primary mt-3">Мой QR-код</Link>}
    {!current.checked_in_at && item.enrollment_open && !current.paid && !["pending","review"].includes(report?.status || "") &&
      <Confirm address={address} sign={funded} label="Отменить запись" action={async () => {
        await eventsApi.enroll(address, item, null);
        await refresh();
      }} />}
    {report && <p className="mt-4" role="status"><b>{statuses[report.status] || report.status}</b> · {Math.floor(report.seconds / 60)} мин · {money(report.amount ?? report.expected)} {report.reason}</p>}
    {!!role?.rate_psh && item.program_budget?.open && !current.paid && !item.chain_pending &&
      (sessions.length ? <Confirm address={address} label={report ? "Обновить подписанный табель" : "Подписать и отправить"}
        action={async form => {
          const intervals: number[][] = [];
          for (const s of sessions) {
            const start = form.get("start-" + s.index);
            const end = form.get("end-" + s.index);
            if (!start && !end) continue;
            if (!start || !end) throw new Error("Заполните начало и окончание смены.");
            const day = new Date((s.start + 18000) * 1000).toISOString().slice(0,10);
            const at = (value: FormDataEntryValue) => Date.parse(day + "T" + value + ":00+05:00") / 1000;
            const a = at(start);
            const b = at(end) + (end === "00:00" ? 86400 : 0);
            if (!(a < b && a >= s.start && b <= s.end && b * 1000 <= Date.now()))
              throw new Error("Укажите прошедшее время в пределах мероприятия.");
            intervals.push([a,b]);
          }
          if (!intervals.length) throw new Error("Укажите хотя бы один интервал.");
          await eventsApi.report(address, item, intervals);
          await refresh();
        }}>
        <h3>Табель участия</h3>
        {sessions.map(s => {
          const old = report?.intervals?.find(([start]) => start >= s.start && start < s.end);
          return <div className="mt-3" key={s.index}>
            <b>{new Date(s.start*1000).toLocaleDateString("ru-RU",{day:"numeric",month:"long",year:"numeric",timeZone:"Asia/Yekaterinburg"})}</b>
            <p className="small muted">{inputTime(s.start)} — {inputTime(s.end)} · Екатеринбург</p>
            <div className="shift-time">
              {["Начало","Окончание"].map((label,i) => <label key={label} className="field">{label}
                <input type="time" step={60} className="input" name={(i ? "end-" : "start-") + s.index}
                  defaultValue={old ? inputTime(old[i]) : ""} />
              </label>)}
            </div>
          </div>;
        })}
      </Confirm> : <p className="mt-3">Табель станет доступен после начала мероприятия.</p>)}
  </div>;
}
