import { useState, useRef } from "react";
import { api, date, status, useData, useTask } from "./client";
import { Reports, type Report } from "./reviews";
import { Scanner, studentName, type Student } from "./orders";
import { Issuer } from "./issuer";

type Base = { id: string; title: string; description: string; photo_url?: string; status: string };
type Product = Base & {
  price_psh: number;
  stock: number;
  category: string;
  pickup_location: string;
  pickup_details: string;
};
type Role = { name: string; position: number; rate_psh: number; seats: number };
type EventRow = Base & {
  location: string;
  organizer: string;
  rules: string;
  budget_psh: number;
  chain_pending: boolean;
  chain_program_id: number | null;
  starts_at: string;
  ends_at: string;
};
type EventInfo = EventRow & {
  roles: Role[];
  participants: (Student & {
    address: string;
    paid: boolean;
    checked_in_at?: string;
    role_position: number;
  })[];
  program_budget?: { remaining: number; reserved: number };
  reports: Report[];
  can_issue: boolean;
};
const eventLink = (id: string) => "#events?id=" + id;
function local(value?: string) {
  if (!value) return "";
  const d = new Date(value);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
function Editor({
  events,
  item,
  close,
}: {
  events: boolean;
  item?: Product | EventInfo;
  close: (saved?: string) => void;
}) {
  const event = item && "roles" in item ? item : undefined;
  const product = item && "stock" in item ? item : undefined;
  const locked = !!event && (event.chain_program_id != null || !!event.participants.length);
  const { run, busy, error, notify } = useTask();
  const [roles, setRoles] = useState(() => event?.roles.map((role, key) => ({ role, key })) || []);
  const seq = useRef(roles.length);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        const text = (key: string) => String(form.get(key) ?? "").trim();
        const num = (key: string) => Number(text(key));
        run(async () => {
          const common = {
            title: text("title"),
            description: text("description"),
            photo_url: text("photo_url") || null,
            status: text("status"),
          };
          const body = events
            ? {
                ...common,
                location: text("location"),
                organizer: text("organizer"),
                rules: text("rules"),
                starts_at: locked ? event?.starts_at : new Date(text("starts_at")).toISOString(),
                ends_at: locked ? event?.ends_at : new Date(text("ends_at")).toISOString(),
                budget_psh: num("budget_psh"),
                roles: roles.map(({ key }) => ({
                  name: text("role" + key),
                  seats: num("seats" + key),
                  rate_psh: num("rate" + key),
                })),
              }
            : {
                ...common,
                price_psh: num("price_psh"),
                category: text("category"),
                pickup_location: text("pickup_location"),
                pickup_details: text("pickup_details"),
                ...(!item && { stock: num("stock") }),
              };
          const result = await api<{ id: string; chain_pending?: boolean }>(
            (events ? "/events" : "/products") + (item ? "/" + item.id : ""),
            item ? "PUT" : "POST",
            body,
          );
          notify(result.chain_pending ? "Операция ожидает подтверждения сети" : "Сохранено");
          close(result.id);
        });
      }}
    >
      <label>
        Название
        <input name="title" defaultValue={item?.title} required maxLength={160} />
      </label>
      <label>
        Фото
        <input name="photo_url" defaultValue={item?.photo_url || ""} placeholder="https://… или /assets/…" />
      </label>
      <label>
        Описание
        <textarea name="description" rows={3} maxLength={6000} defaultValue={item?.description} />
      </label>
      <div className="grid">
        {events ? (
          <>
            <label>
              Место
              <input name="location" defaultValue={event?.location} required maxLength={240} />
            </label>
            <label>
              Организатор
              <input name="organizer" defaultValue={event?.organizer} required maxLength={160} />
            </label>
            <label>
              Начало
              <input
                type="datetime-local"
                name="starts_at"
                required
                readOnly={locked}
                defaultValue={local(event?.starts_at)}
              />
            </label>
            <label>
              Окончание
              <input
                type="datetime-local"
                name="ends_at"
                required
                readOnly={locked}
                defaultValue={local(event?.ends_at)}
              />
            </label>
            <label>
              Лимит бюджета, PSH (0 — авторасчёт)
              <input
                type="number"
                min={0}
                max={1000000000}
                name="budget_psh"
                required
                readOnly={locked}
                defaultValue={event?.budget_psh ?? 0}
              />
            </label>
          </>
        ) : (
          <>
            <label>
              Категория
              <select name="category" defaultValue={product?.category}>
                <option value="canteen">Столовая</option>
                <option value="shops">Магазины</option>
                <option value="services">Клубы и услуги</option>
              </select>
            </label>
            <label>
              Цена, PSH
              <input
                type="number"
                name="price_psh"
                min={1}
                max={1000000}
                required
                defaultValue={product?.price_psh}
              />
            </label>
            {!item && (
              <label>
                Начальный остаток
                <input name="stock" type="number" required min={0} max={1000000} defaultValue={0} />
              </label>
            )}
            <label>
              Место выдачи
              <input
                name="pickup_location"
                required
                maxLength={240}
                defaultValue={product?.pickup_location}
              />
            </label>
            <label>
              Время и условия выдачи
              <input name="pickup_details" maxLength={500} defaultValue={product?.pickup_details} />
            </label>
          </>
        )}
        <label>
          Статус
          <select name="status" defaultValue={item?.status ?? (events ? "draft" : "active")}>
            <option value="draft">Черновик</option>
            {events ? (
              <>
                <option value="published">Опубликовано</option>
                <option value="closed">Запись закрыта</option>
              </>
            ) : (
              <option value="active">В каталоге</option>
            )}
          </select>
        </label>
      </div>
      {events && (
        <>
          <label>
            Правила участия и начисления
            <textarea name="rules" defaultValue={event?.rules} rows={3} maxLength={6000} />
          </label>
          <fieldset>
            <legend>Роли</legend>
            {roles.map(({ role, key }) => (
              <div className="role" key={key}>
                <label>
                  Роль
                  <input
                    required
                    name={"role" + key}
                    maxLength={120}
                    readOnly={locked}
                    defaultValue={role.name}
                  />
                </label>
                <label>
                  Ставка
                  <input
                    required
                    name={"rate" + key}
                    type="number"
                    min={0}
                    max={1000000}
                    readOnly={locked}
                    defaultValue={role.rate_psh}
                  />
                </label>
                <label>
                  Места
                  <input
                    required
                    name={"seats" + key}
                    type="number"
                    min={1}
                    max={100000}
                    readOnly={locked}
                    defaultValue={role.seats}
                  />
                </label>
                {!locked && (
                  <button type="button" onClick={() => setRoles(roles.filter((r) => r.key !== key))}>
                    Убрать
                  </button>
                )}
              </div>
            ))}
            {!locked && (
              <button
                type="button"
                disabled={roles.length >= 24}
                onClick={() =>
                  setRoles([
                    ...roles,
                    { key: seq.current++, role: { position: roles.length, name: "", rate_psh: 0, seats: 1 } },
                  ])
                }
              >
                Добавить роль
              </button>
            )}
          </fieldset>
        </>
      )}
      <div className="actions">
        <button disabled={busy}>Сохранить</button>
        <button type="button" disabled={busy} onClick={() => close()}>
          Отмена
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </form>
  );
}

function Entry({
  item,
  edit,
  reload,
}: {
  item: Product | EventRow;
  edit: (row: Product | EventInfo) => void;
  reload: () => void;
}) {
  const [mode, setMode] = useState<"archive" | "stock">();
  const { run, busy, error } = useTask();
  const event = "starts_at" in item;
  const url = (event ? "/events/" : "/products/") + item.id;
  return (
    <article>
      {item.photo_url && <img src={item.photo_url} loading="lazy" alt="" />}
      <h3>{item.title}</h3>
      <small>{status(item.status)}</small>
      {event ? (
        <p>
          {date(item.starts_at)} · {item.location} ·{" "}
          {item.chain_program_id == null ? "лимит" : "бюджет программы"} {item.budget_psh} PSH
        </p>
      ) : (
        <p>
          {item.price_psh} PSH · остаток {item.stock} · {item.pickup_location}
        </p>
      )}
      <div className="actions">
        {event && <button onClick={() => (location.hash = eventLink(item.id))}>Открыть</button>}
        {item.status !== "archived" && (
          <>
            <button
              disabled={busy}
              onClick={() => run(async () => edit(event ? await api<EventInfo>(url) : item))}
            >
              Редактировать
            </button>
            {event ? (
              item.status !== "draft" &&
              !item.chain_pending && (
                <button onClick={() => (location.hash = eventLink(item.id) + "&scan=1")}>
                  Отметить студента
                </button>
              )
            ) : (
              <button onClick={() => setMode("stock")}>Пополнить</button>
            )}
            <button onClick={() => setMode("archive")}>В архив</button>
          </>
        )}
      </div>
      {mode && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const quantity = Number(new FormData(e.currentTarget).get("quantity"));
            run(async () => {
              if (mode === "stock") await api(url + "/restock", "POST", { quantity });
              else await api(url, "DELETE");
              setMode(undefined);
              reload();
            });
          }}
        >
          {mode === "stock" ? (
            <label>
              Добавить единиц
              <input type="number" name="quantity" required min={1} max={1000000} />
            </label>
          ) : (
            <p>
              {event
                ? "Архивировать мероприятие? Приём табелей завершится, остаток резерва вернётся в казну."
                : "Перенести товар в архив?"}
            </p>
          )}
          <div className="actions">
            <button disabled={busy}>{mode === "stock" ? "Пополнить остаток" : "Подтвердить"}</button>
            <button type="button" disabled={busy} onClick={() => setMode(undefined)}>
              Отмена
            </button>
          </div>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
    </article>
  );
}
export function Catalog({ events }: { events: boolean }) {
  const { data, error, reload } = useData<(EventRow | Product)[]>(events ? "/events" : "/products");
  const [editing, edit] = useState<Product | EventInfo | null>();
  if (editing !== undefined)
    return (
      <Editor
        events={events}
        item={editing ?? undefined}
        close={(id) => {
          edit(undefined);
          if (id && events) location.hash = eventLink(id);
          else if (id) reload();
        }}
      />
    );
  return (
    <>
      <h2>{events ? "Мероприятия" : "Товары"}</h2>
      <button className="primary" onClick={() => edit(null)}>
        {events ? "Создать мероприятие" : "Создать товар"}
      </button>
      <div className="list">
        {error ||
          (!data
            ? "Загрузка…"
            : data.length
              ? data.map((item) => <Entry key={item.id} item={item} edit={edit} reload={reload} />)
              : "Здесь пока нет записей.")}
      </div>
    </>
  );
}
export function EventDetails({ id, scan }: { id: string; scan: boolean }) {
  const path = "/events/" + id;
  const { data: e, error, reload } = useData<EventInfo>(path);
  const [editing, edit] = useState(false);
  const [scanning, setScan] = useState(scan);
  if (!e) return error || "Загрузка…";
  if (editing)
    return (
      <Editor
        events
        item={e}
        close={(saved) => {
          edit(false);
          if (saved) reload();
        }}
      />
    );
  const editable = e.status !== "archived" && !e.chain_pending;
  return (
    <>
      <button onClick={() => (location.hash = "events")}>К мероприятиям</button>
      <h2>{e.title}</h2>
      <p>
        {status(e.status)} · {date(e.starts_at)} — {date(e.ends_at)} · {e.location}
      </p>
      {error && <p role="alert">{error}</p>}
      {e.program_budget ? (
        <p>
          Программа Ganache №{e.chain_program_id} · остаток {e.program_budget.remaining} из{" "}
          {e.program_budget.reserved} PSH
        </p>
      ) : (
        e.roles.some((r) => r.rate_psh > 0) && (
          <p>Бюджет ещё не зарезервирован. Сохраните мероприятие в статусе «Опубликовано».</p>
        )
      )}
      {e.chain_pending && (
        <>
          <p>Операция ожидает подтверждения сети.</p>
          <button onClick={reload}>Обновить</button>
        </>
      )}
      {editable && (
        <div className="actions">
          <button onClick={() => edit(true)}>Редактировать</button>
          {e.status !== "draft" && <button onClick={() => setScan(true)}>Отметить студента</button>}
        </div>
      )}
      <h3>
        Отмечено · {e.participants.filter((p) => p.checked_in_at).length} из {e.participants.length}
      </h3>
      <div className="list">
        {e.participants.map((p) => (
          <article key={p.address}>
            <h3>{p.display_name || p.address}</h3>
            <p>
              {e.roles.find((r) => r.position === p.role_position)?.name || "Участник"} {p.group_name}
            </p>
            {p.checked_in_at && <p>Присутствие отмечено · {date(p.checked_in_at)}</p>}
            {p.paid && <small>Начислено</small>}
          </article>
        ))}
      </div>
      {e.can_issue && e.reports.some((r) => r.actions.confirm) && (
        <Issuer path={path + "/issuer/"} reload={reload} />
      )}
      <h3>Табели</h3>
      <Reports path={path + "/reports"} rows={e.reports} reload={reload} />
      {editable && e.status !== "draft" && scanning && (
        <Scanner
          title={e.title}
          close={() => setScan(false)}
          scan={async (token) => {
            const student = await api<Student>(path + "/check-in", "POST", { token });
            reload();
            return "Присутствие отмечено · " + studentName(student);
          }}
        />
      )}
    </>
  );
}
