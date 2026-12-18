import { useEffect, useRef, useState, type ReactNode } from "react";
import { api, date, status, useData, useTask } from "./client";

export type Student = { display_name: string; group_name?: string };
export const studentName = (s: Student) => [s.display_name, s.group_name].filter(Boolean).join(" · ");
export function Scanner({
  title,
  close,
  scan,
}: {
  title: string;
  close: () => void;
  scan: (token: string) => Promise<ReactNode>;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    video = useRef<HTMLVideoElement>(null),
    canvas = useRef<HTMLCanvasElement>(null);
  const [note, setNote] = useState("Наведите камеру на QR-код студента");
  const [result, setResult] = useState<ReactNode>();
  const [reading, read] = useState(true);
  const locked = useRef(false);
  const scanRef = useRef(scan);
  useEffect(() => {
    scanRef.current = scan;
  }, [scan]);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  function decode(image: CanvasImageSource, w: number, h: number) {
    const c = canvas.current!;
    const scale = Math.min(1, 1200 / Math.max(w, h));
    c.width = Math.round(w * scale);
    c.height = Math.round(h * scale);
    const ctx = c.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(image, 0, 0, c.width, c.height);
    return window.jsQR?.(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height)?.data;
  }
  async function submit(token: string) {
    if (!dialog.current?.open || locked.current) return;
    locked.current = true;
    read(false);
    setNote("Проверяем код…");
    try {
      setResult(await scanRef.current(token));
      setNote("");
    } catch (e) {
      setNote((e as Error).message);
      setResult("Повторите попытку");
    }
  }
  useEffect(() => {
    if (!reading) return;
    let active = true,
      stream: MediaStream | undefined,
      timer: number;
    const el = video.current!;
    function tick() {
      if (!active) return;
      const token = el.readyState >= 2 && el.videoWidth ? decode(el, el.videoWidth, el.videoHeight) : null;
      if (token) void submit(token);
      else timer = window.setTimeout(tick, 250);
    }
    async function start() {
      const camera = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      if (!active) {
        camera.getTracks().forEach((t) => t.stop());
        return;
      }
      stream = camera;
      el.srcObject = camera;
      await el.play();
      tick();
    }
    start().catch(() => {
      stream?.getTracks().forEach((t) => t.stop());
      if (active) setNote("Камера недоступна. Выберите снимок QR.");
    });
    return () => {
      active = false;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
      el.srcObject = null;
    };
  }, [reading]);
  return (
    <dialog ref={dialog} aria-label={title} onCancel={close}>
      <h3>{title}</h3>
      <canvas hidden ref={canvas} />
      {reading && (
        <>
          <video muted playsInline ref={video} />
          <label>
            Выбрать изображение QR
            <input
              type="file"
              accept="image/*"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                e.target.value = "";
                try {
                  const bitmap = await createImageBitmap(file);
                  try {
                    if (!canvas.current) return;
                    const token = decode(bitmap, bitmap.width, bitmap.height);
                    if (token) await submit(token);
                    else setNote("QR не найден. Выберите более чёткое изображение.");
                  } finally {
                    bitmap.close();
                  }
                } catch {
                  setNote("Не удалось прочитать изображение");
                }
              }}
            />
          </label>
        </>
      )}
      <p role="status">{note}</p>
      <div data-result="">{result}</div>
      {result && (
        <button
          onClick={() => {
            locked.current = false;
            setResult(undefined);
            read(true);
            setNote("Наведите камеру на QR-код студента");
          }}
        >
          Сканировать снова
        </button>
      )}
      <button onClick={close}>Закрыть</button>
    </dialog>
  );
}
type Order = {
  id: string;
  status: string;
  total_psh: number;
  created_at: string;
  picked_up_at?: string;
  items: { title: string; quantity: number; pickup_location: string }[];
};
type Ready = Order & { confirmation: { token: string } };
function Summary({ o }: { o: Order }) {
  return (
    <>
      <h3>Заказ {o.id}</h3>
      <p>
        {o.picked_up_at
          ? "Выдан " + date(o.picked_up_at)
          : o.status === "paid"
            ? "К выдаче"
            : status(o.status)}{" "}
        · {o.total_psh} PSH
      </p>
      {o.items.map((item, i) => (
        <p key={i}>
          {item.title} × {item.quantity} · {item.pickup_location}
        </p>
      ))}
      <small>{date(o.created_at)}</small>
    </>
  );
}
function Pickup({ order, reload }: { order: Ready; reload: () => void }) {
  const { run, busy, error } = useTask();
  const [issued, setIssued] = useState("");
  return (
    <article>
      {issued ? (
        "Заказ выдан · " + date(issued)
      ) : (
        <>
          <Summary o={order} />
          <button
            disabled={busy}
            onClick={() =>
              run(async () => {
                const res = await api<{ picked_up_at: string }>("/orders/" + order.id + "/pickup", "POST", {
                  confirmation: order.confirmation.token,
                });
                setIssued(res.picked_up_at);
                reload();
              })
            }
          >
            Выдать заказ
          </button>
          {error}
        </>
      )}
    </article>
  );
}
export function Orders() {
  const { data, error, reload } = useData<Order[]>("/orders");
  const [target, setTarget] = useState<string>();
  return (
    <>
      <h2>Заказы</h2>
      <button onClick={() => setTarget("")}>Сканировать QR студента</button>
      <div className="list">
        {error ||
          (!data
            ? "Загрузка…"
            : !data.length
              ? "Здесь пока нет записей."
              : data.map((o) => (
                  <article key={o.id}>
                    <Summary o={o} />
                    {o.status === "paid" && !o.picked_up_at && (
                      <button onClick={() => setTarget(o.id)}>Сканировать QR</button>
                    )}
                  </article>
                )))}
      </div>
      {target !== undefined && (
        <Scanner
          title="Выдача заказов"
          close={() => setTarget(undefined)}
          scan={async (token) => {
            const result = await api<{ orders: Ready[]; student: Student }>("/orders/by-qr", "POST", {
              token,
            });
            const ready = result.orders.filter((o) => !target || o.id === target);
            if (!ready.length && target) throw Error("Этот заказ недоступен для выдачи данному студенту");
            return (
              <>
                <p>
                  {studentName(result.student)} ·{" "}
                  {ready.length ? "Сверьте получателя и состав заказа" : "Нет заказов к выдаче"}
                </p>
                {ready.map((o) => (
                  <Pickup key={o.id} order={o} reload={reload} />
                ))}
              </>
            );
          }}
        />
      )}
    </>
  );
}
