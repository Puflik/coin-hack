import { createContext, useContext, useState, useEffect, useCallback } from "react";
const labels: Record<string, string> = {
  draft: "Черновик",
  published: "Опубликовано",
  closed: "Запись закрыта",
  archived: "В архиве",
  active: "В каталоге",
  paying: "Проверяется оплата",
  paid: "Оплачен",
  failed: "Оплата отклонена",
  pending: "На проверке",
  resolved: "Решено",
  rejected: "Отклонено",
  review: "На ручной проверке",
  awaiting_approval: "Ждёт выплаты",
  approved: "Выплачено",
  needs_review: "На ручной проверке",
  in_review: "Анализируется",
  already_paid: "Уже выплачено",
};
const errors: Record<string, string> = {
  product_not_editable: "Товар в архиве",
  event_not_editable: "Мероприятие нельзя изменить в этом статусе",
};

export const date = (v: string | number) => new Date(v).toLocaleString("ru-RU");
export const status = (v: string) => labels[v] ?? v;
export const AdminContext = createContext<{
  notify: (text: string, error?: boolean) => void;
  expire: () => void;
}>({ notify: () => {}, expire: () => {} });
export async function api<T = unknown>(url: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch("/api/v1/admin" + url, {
    method,
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 204) return undefined as T;
  const value = await response.json();
  if (!response.ok)
    throw Object.assign(new Error(errors[value.code] || value.message || value.code), {
      status: response.status,
    });
  return value;
}

export function useTask() {
  const { notify, expire } = useContext(AdminContext);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = useCallback(
    async (task: () => Promise<void>) => {
      setBusy(true);
      setError("");
      try {
        await task();
      } catch (e) {
        if (e instanceof Error && "status" in e && e.status === 401) expire();
        setError(e instanceof Error ? e.message : "Ошибка запроса");
      } finally {
        setBusy(false);
      }
    },
    [expire],
  );
  return { run, busy, error, notify };
}
export function useData<T>(path: string) {
  const [data, setData] = useState<T>();
  const [revision, setRevision] = useState(0);
  const { run, error } = useTask();
  useEffect(() => {
    let active = true;
    run(async () => {
      try {
        const item = await api<T>(path);
        if (active) setData(item);
      } catch (e) {
        if (active) throw e;
      }
    });
    return () => {
      active = false;
    };
  }, [run, path, revision]);
  return { data, error, reload: () => setRevision((i) => i + 1) };
}
