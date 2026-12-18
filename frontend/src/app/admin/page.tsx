"use client";

import { useCallback, useEffect, useState } from "react";
import Script from "next/script";
import { api, AdminContext } from "./client";
import { Catalog, EventDetails } from "./catalog";
import { Orders } from "./orders";
import { Cases, Attendance } from "./reviews";
import { Network, Transactions, Explorer } from "./network";
import "./admin.css";

type Admin = { can_manage_admins: boolean };
const tabs = {
  events: "Мероприятия",
  products: "Товары",
  orders: "Заказы",
  attendance: "Табели",
  cases: "Обращения",
  network: "Участники, казна и сеть",
  transactions: "Журнал операций",
  explorer: "Обозреватель блоков",
  accounts: "Администраторы",
};
type Notify = (text: string, error?: boolean) => void;

function Section({ route, notify, expire }: { route: string; notify: Notify; expire: () => void }) {
  const [tab, search] = route.split("?");
  const params = new URLSearchParams(search);
  const event = params.get("id");
  return (
    <AdminContext.Provider value={{ notify, expire }}>
      <section aria-label="Содержимое раздела">
        {tab === "events" &&
          (event && /^[a-f0-9-]{36}$/i.test(event) ? (
            <EventDetails id={event} scan={params.has("scan")} />
          ) : (
            <Catalog events />
          ))}
        {tab === "products" && <Catalog events={false} />}
        {tab === "orders" && <Orders />}
        {tab === "cases" && <Cases />}
        {tab === "attendance" && <Attendance />}
        {tab === "transactions" && <Transactions params={params} />}
        {tab === "explorer" && <Explorer params={params} />}
        {tab === "network" && <Network />}
      </section>
    </AdminContext.Provider>
  );
}

type Account = Admin & {
  id: string;
  display_name: string;
  login_normalized: string;
  disabled_at: string | null;
};
function Accounts({ notify, expire }: { notify: Notify; expire: () => void }) {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [link, setLink] = useState("");
  const [selected, select] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const fail = useCallback(
    (e: Error & { status?: number }) => {
      if (e.status === 401) expire();
      notify(e.message, true);
    },
    [notify, expire],
  );
  useEffect(() => {
    let active = true;
    api<Account[]>("/accounts")
      .then((rows) => active && setAccounts(rows))
      .catch((e) => active && fail(e));
    return () => {
      active = false;
    };
  }, [revision, fail]);
  return (
    <section>
      <h2>Администраторы</h2>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          const form = e.currentTarget;
          setBusy(true);
          setLink("");
          try {
            const invite = await api<{ login_normalized: string; token: string }>(
              "/accounts",
              "POST",
              Object.fromEntries(new FormData(form)),
            );
            setLink(
              location.origin +
                "/admin#" +
                new URLSearchParams({ login: invite.login_normalized, token: invite.token }),
            );
            form.reset();
            refresh((n) => n + 1);
            notify("Ссылка действует 24 часа. Передайте её преподавателю лично.");
          } catch (e) {
            fail(e as Error);
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          Логин
          <input name="login" required pattern="[a-zA-Z0-9_.\-]{3,48}" />
        </label>
        <label>
          Имя
          <input name="name" required maxLength={120} />
        </label>
        <button disabled={busy}>Создать приглашение</button>
        {link && (
          <label>
            Ссылка на приглашение
            <input readOnly value={link} onFocus={(e) => e.target.select()} />
          </label>
        )}
      </form>
      <div className="list">
        {accounts.map((row) => (
          <article key={row.id}>
            <h3>{row.display_name}</h3>
            <p>{row.login_normalized}</p>
            {row.disabled_at ? (
              <small>Доступ отключён</small>
            ) : row.can_manage_admins ? (
              <small>Управление администраторами</small>
            ) : selected !== row.id ? (
              <button onClick={() => select(row.id)}>Отключить</button>
            ) : (
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setBusy(true);
                  try {
                    await api("/accounts/" + row.id, "DELETE");
                    select("");
                    setLink("");
                    refresh((n) => n + 1);
                    notify("Доступ отключён");
                  } catch (e) {
                    fail(e as Error);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <p>Отключить доступ для {row.login_normalized} и завершить все сеансы?</p>
                <div className="actions">
                  <button disabled={busy}>Отключить доступ</button>
                  <button type="button" onClick={() => select("")}>
                    Отмена
                  </button>
                </div>
              </form>
            )}
          </article>
        ))}
      </div>
    </section>
  );
}

export default function AdminPage() {
  const [admin, setAdmin] = useState<Admin | null>();
  const [revision, refresh] = useState(0);
  const [hash, setHash] = useState("");
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState({ text: "", error: false });
  const notify = useCallback((text: string, error = false) => setFeedback({ text, error }), []);
  const expire = useCallback(() => setAdmin(null), []);
  useEffect(() => {
    function route() {
      setHash(location.hash.slice(1));
      notify("");
    }
    route();
    window.addEventListener("hashchange", route);
    let active = true;
    api<Admin>("/auth/me")
      .then((me) => active && setAdmin(me))
      .catch((e) => {
        if (!active) return;
        expire();
        if (e.status !== 401) notify(e.message, true);
      });
    return () => {
      active = false;
      window.removeEventListener("hashchange", route);
    };
  }, [expire, notify]);
  const params = new URLSearchParams(hash);
  const activate = params.has("login") && params.has("token");
  const signedIn = admin && !activate;
  const visible = Object.entries(tabs).filter(([id]) => id !== "accounts" || admin?.can_manage_admins);
  const tab = visible.find(([id]) => id === hash.split("?")[0])?.[0] || "events";
  async function submit(action: string, body?: Record<string, unknown>) {
    setBusy(true);
    notify("");
    try {
      const me = await api<Admin>("/auth/" + action, "POST", body);
      if (action === "login") setAdmin(me);
      else {
        history.replaceState(null, "", "/admin");
        setHash("");
        expire();
        if (action === "activate") notify("Приглашение активировано. Войдите с новым паролем.");
      }
    } catch (e) {
      notify((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="admin-root">
      <title>Администрирование · Пшик</title>
      <header>
        <a className="brand" href="/">
          Пшик
        </a>
        {signedIn && (
          <button disabled={busy} onClick={() => submit("logout")}>
            Выйти
          </button>
        )}
      </header>
      <main id="app" className={signedIn ? "" : "auth"}>
        <h1>{activate ? "Активация приглашения" : "Кабинет администратора"}</h1>
        <p role="status" id="feedback" data-error={feedback.error || undefined}>
          {feedback.text}
        </p>
        {admin === undefined ? (
          "Загрузка…"
        ) : signedIn ? (
          <>
            <Script src="/vendor/jsQR.js" />
            <nav aria-label="Разделы кабинета">
              {visible.map(([id, label]) => (
                <button
                  key={id}
                  aria-current={tab === id ? "page" : undefined}
                  onClick={() => {
                    if (location.hash === "#" + id) refresh((n) => n + 1);
                    else location.hash = id;
                  }}
                >
                  {label}
                </button>
              ))}
            </nav>
            {tab === "accounts" ? (
              <Accounts notify={notify} expire={expire} />
            ) : (
              <Section
                key={hash + ":" + revision}
                route={tab === hash.split("?")[0] ? hash : tab}
                notify={notify}
                expire={expire}
              />
            )}
          </>
        ) : (
          <form
            key={activate ? hash : "login"}
            id={activate ? "activate" : "login"}
            onSubmit={(e) => {
              e.preventDefault();
              const data = Object.fromEntries(new FormData(e.currentTarget));
              if (activate) submit("activate", { ...data, token: params.get("token") });
              else submit("login", data);
            }}
          >
            <label>
              Логин
              <input
                name="login"
                required
                readOnly={activate}
                defaultValue={activate ? params.get("login")! : ""}
                autoComplete="username"
              />
            </label>
            <label>
              {activate ? "Задайте пароль" : "Пароль"}
              <input
                name="password"
                type="password"
                required
                minLength={activate ? 12 : undefined}
                maxLength={128}
                autoComplete={activate ? "new-password" : "current-password"}
              />
            </label>
            <button disabled={busy}>{activate ? "Активировать" : "Войти"}</button>
          </form>
        )}
      </main>
    </div>
  );
}
