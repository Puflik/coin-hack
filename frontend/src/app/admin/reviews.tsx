import { useState } from "react";
import { api, date, status, useData, useTask } from "./client";

export type Report = {
  key: string;
  student_name: string;
  event_id?: string;
  event_title?: string;
  program: number;
  role: number;
  role_name?: string;
  seconds: number;
  amount?: number;
  expected: number;
  status: string;
  confirmation?: string;
  intervals: [number, number][];
  reason?: string;
  tx?: string;
  actions: { confirm: boolean; pay: boolean; reject: boolean };
};
type Action = "pay" | "reject" | "confirm";
type Context = { path: string; reload: () => void };
function ReportCard({ r, path, reload }: Context & { r: Report }) {
  const [action, choose] = useState<Action>();
  const { busy, run, error, notify } = useTask();
  const detail =
    r.status === "pending" && r.confirmation
      ? r.confirmation === "awaiting_approval"
        ? "Подтверждён · ждёт выплаты"
        : status(r.confirmation)
      : status(r.status);
  function send(kind: Action, reason?: string) {
    run(async () => {
      if (kind === "reject" && !reason) throw Error("Укажите причину отклонения");
      const result = await api<{ status: string; amount: number }>(path + "/" + kind, "POST", {
        key: r.key,
        reason,
      });
      choose(undefined);
      reload();
      notify(
        kind === "reject"
          ? "Табель отклонён"
          : kind === "confirm"
            ? result.status === "in_review"
              ? "Табель отправлен на анализ"
              : "Табель подтверждён"
            : ["approved", "already_paid"].includes(result.status)
              ? "Начислено " + result.amount + " PSH"
              : "Проверьте статус выплаты",
      );
    });
  }
  return (
    <article>
      <h3>{r.student_name}</h3>
      {path === "/attendance" &&
        (r.event_id ? (
          <a href={"#events?id=" + r.event_id}>{r.event_title}</a>
        ) : (
          "Программа " + (r.program + 1)
        ))}
      <p>
        {r.role_name || "Роль " + r.role} · {Math.floor(r.seconds / 60)} мин · {r.amount ?? r.expected} PSH
      </p>
      <small>{detail}</small>
      {r.intervals.map(([a, b]) => (
        <p key={a}>
          {date(a * 1000)} — {date(b * 1000)}
        </p>
      ))}
      {r.reason && <p>{r.reason}</p>}
      {r.tx && <p>Транзакция {r.tx}</p>}
      <div className="actions">
        {r.actions.confirm && (
          <button disabled={busy} onClick={() => send("confirm")}>
            Подтвердить табель
          </button>
        )}
        {r.actions.pay && (
          <button disabled={busy} onClick={() => choose("pay")}>
            Начислить {r.expected} PSH
          </button>
        )}
        {r.actions.reject && (
          <button disabled={busy} onClick={() => choose("reject")}>
            Отклонить
          </button>
        )}
      </div>
      {action && r.actions[action] && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send(action, new FormData(e.currentTarget).get("reason")?.toString().trim());
          }}
        >
          {action === "reject" ? (
            <label>
              Причина отклонения
              <textarea required name="reason" maxLength={200} />
            </label>
          ) : (
            <p>Начислить студенту {r.expected} PSH?</p>
          )}
          <div className="actions">
            <button disabled={busy}>
              {action === "reject" ? "Отклонить табель" : "Подтвердить начисление"}
            </button>
            <button type="button" onClick={() => choose(undefined)}>
              Отмена
            </button>
          </div>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </article>
  );
}
export function Reports({ rows, ...props }: Context & { rows: Report[] }) {
  return (
    <div className="list">
      {rows.length ? rows.map((r) => <ReportCard key={r.key} r={r} {...props} />) : "Здесь пока нет записей."}
    </div>
  );
}
export function Attendance() {
  const { data, error, reload } = useData<Report[]>("/attendance");
  return (
    <>
      <h2>Табели</h2>
      {error || (!data ? "Загрузка…" : <Reports rows={data} path="/attendance" reload={reload} />)}
    </>
  );
}
type Ticket = {
  id: string;
  topic: string;
  createdAt: number;
  source: string;
  status: string;
  automatic: boolean;
  evidence?: unknown;
  checkedBy?: string;
  arbiterComment?: string;
  review?: { model_explanation?: string; explanation?: string };
  answer?: string;
  address: string;
  ref?: string;
  amount?: number;
  tx?: string;
  text: string;
  options: { status: string; amount: number; key: string; version: string; title: string; minutes: number }[];
};
const topics: Record<string, string> = {
  reward: "Начисление за мероприятие",
  order: "Заказ",
  transfer: "Перевод",
  other: "Другое",
};
function TicketCard({ item: t, reload }: { item: Ticket; reload: () => void }) {
  const active = ["open", "waiting_organizer", "needs_review", "in_review", "awaiting_approval"].includes(
    t.status,
  );
  const processing =
    t.automatic || (t.status === "in_review" && t.evidence && Date.now() / 1000 - t.createdAt < 240);
  const manual = active && !processing;
  const options = t.options.filter((o) => o.status === "pending" && o.amount > 0);
  const note =
    t.arbiterComment ||
    (!t.checkedBy && (t.review?.model_explanation || t.review?.explanation)) ||
    (processing
      ? "Сверяю табель и историю начислений."
      : manual
        ? "Недостаточно данных для автоматического решения. Проверьте обращение вручную."
        : t.checkedBy
          ? "Обращение рассмотрел администратор."
          : t.answer);
  const { run, busy, error, notify } = useTask();
  const [preview, setPreview] = useState<number>();
  return (
    <article className={manual ? "case-active" : ""}>
      <h3 title={t.id}>
        Обращение № {t.id.slice(0, 8)} · {topics[t.topic] || t.topic}
      </h3>
      <small>
        {date(t.createdAt * 1000)} · {t.source === "telegram" ? "Telegram" : "Сайт"}
      </small>
      <p>{t.text}</p>
      <small>
        {t.address} {t.ref}
      </small>
      <p>
        <b>Результат</b> · {manual ? "Нужно решение администратора" : status(t.status)}{" "}
        {t.amount != null && "· " + t.amount + " PSH"}
      </p>
      <p>
        <b>Арбитр</b> · {note || "Комментария нет"}
      </p>
      {t.answer && note !== t.answer && (
        <p>
          <b>Решение</b> · {t.answer}
        </p>
      )}
      {t.tx && <code>{t.tx}</code>}
      {manual && (
        <form
          onChange={() => setPreview(undefined)}
          onSubmit={(e) => {
            e.preventDefault();
            const submit = (e.nativeEvent as SubmitEvent).submitter;
            if (!(submit instanceof HTMLButtonElement) || busy) return;
            const action = submit.value;
            const values = new FormData(e.currentTarget);
            const reason = String(values.get("reason") || "").trim();
            const report = options.find((o) => o.key === values.get("report"));
            run(async () => {
              if (!reason) throw Error("Напишите решение.");
              if (action !== "resolve" && !report) throw Error("Выберите табель.");
              if (action === "issue" && preview === undefined) return;
              const result = await api<{ amount: number; status: string }>(
                "/cases/" + encodeURIComponent(t.id) + "/actions",
                "POST",
                {
                  action,
                  reason,
                  ...(action === "resolve" ? {} : { key: report?.key, version: report?.version }),
                },
              );
              if (action === "checkIssue") {
                setPreview(result.amount);
                return;
              }
              setPreview(undefined);
              reload();
              notify(status(result.status));
            });
          }}
        >
          {options.length ? (
            <label>
              Операция эмитента
              <select name="report" disabled={busy} defaultValue={options.length === 1 ? options[0].key : ""}>
                <option value="">Выберите табель для начисления</option>
                {options.map((o) => (
                  <option key={o.key} value={o.key}>
                    {o.title} · {o.minutes} мин · {o.amount} PSH
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <small>Нет доступного табеля для начисления.</small>
          )}
          <label>
            Решение администратора
            <textarea
              name="reason"
              required
              maxLength={400}
              disabled={busy}
              placeholder="Опишите операцию и её основание или причину закрытия"
            />
          </label>
          <div className="actions">
            {options.length > 0 && (
              <button disabled={busy} value="checkIssue">
                Передать эмитенту
              </button>
            )}
            <button disabled={busy} value="resolve">
              Закрыть без выплаты
            </button>
          </div>
          {preview !== undefined && (
            <button disabled={busy} value="issue">
              Подтвердить начисление {preview} PSH
            </button>
          )}
          <p role="status">{busy ? "Проверяем…" : error}</p>
        </form>
      )}
    </article>
  );
}
export function Cases() {
  const { data, error, reload } = useData<Ticket[]>("/cases");
  const rows = data?.filter((t) => ["site", "telegram"].includes(t.source));
  return (
    <>
      <h2>Обращения</h2>
      <div className="list">
        {error ||
          (!rows
            ? "Загрузка…"
            : rows.length
              ? rows.map((t) => <TicketCard key={t.id} item={t} reload={reload} />)
              : "Здесь пока нет записей.")}
      </div>
    </>
  );
}
