import { useState } from "react";
import { api, useTask } from "./client";

type Draft = {
  student: string;
  amount: number;
  event: string;
  role: string;
  address: string;
  reason: string;
  seconds: number;
  rate: number;
  expires: number;
  token: string;
};
function encode(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(Error("Не удалось прочитать файл"));
    reader.readAsDataURL(file);
  });
}
export function Issuer({ path, reload }: { path: string; reload: () => void }) {
  const [text, setText] = useState("");
  const [rows, setRows] = useState<Draft[]>([]);
  const { run, error, busy, notify } = useTask();
  return (
    <section>
      <h3>Заявка эмитенту</h3>
      <p>
        Один участник на строку. Укажите точное имя из табеля или адрес кошелька и основание. Размер награды
        рассчитает сервер.
      </p>
      <label>
        Текст заявки
        <textarea
          rows={4}
          maxLength={10000}
          placeholder="Иван Петров — помог с регистрацией участников"
          value={text}
          disabled={busy}
          onChange={(e) => {
            setText(e.target.value);
            setRows([]);
          }}
        />
      </label>
      <label>
        Excel или голосовое сообщение
        <input
          type="file"
          accept=".xlsx,.ogg,.oga,.wav,.webm"
          disabled={busy}
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            e.target.value = "";
            setRows([]);
            run(async () => {
              if (file.size > 600000) throw Error("Размер файла превышает 600 КБ");
              if (!/\.(xlsx|ogg|oga|webm|wav)$/i.test(file.name))
                throw Error("Выберите Excel, OGG, WAV или WebM");
              const kind = /\.xlsx$/i.test(file.name) ? "xlsx" : "voice";
              const result = await api<{ text: string }>(path + "import", "POST", {
                kind,
                encoded: await encode(file),
              });
              setText(result.text);
              notify("Проверьте текст из файла перед расчётом");
            });
          }}
        />
      </label>
      <p>
        Excel с одним листом, без заголовка и формул. В первом столбце имя, во втором основание. До 25 строк.
        Аудио OGG, WAV или WebM до минуты. Размер файла до 600 КБ.
      </p>
      <button
        disabled={busy || !text.trim()}
        onClick={() =>
          run(async () => {
            setRows([]);
            setRows(await api<Draft[]>(path + "preview", "POST", { text }));
          })
        }
      >
        Проверить и рассчитать
      </button>
      {error && <p role="alert">{error}</p>}
      <div className="list" aria-live="polite">
        {rows.map((item) => (
          <article key={item.token}>
            <h3>
              {item.student} · {item.amount} PSH
            </h3>
            <p>
              {item.event} · {item.role} · {item.address}
            </p>
            <p>{item.reason}</p>
            <p>
              {item.seconds} с × {item.rate} PSH/ч ÷ 3600, с округлением вниз
            </p>
            <button
              disabled={busy}
              onClick={() =>
                run(async () => {
                  const { reason, expires, token } = item;
                  const result = await api<{ status: string }>(path + "confirm", "POST", {
                    reason,
                    expires,
                    token,
                  });
                  setRows(rows.filter((r) => r.token !== token));
                  notify(
                    result.status === "awaiting_approval" ? "Проверено эмитентом" : "Заявка на проверке",
                  );
                  reload();
                })
              }
            >
              Подтвердить табель и передать эмитенту
            </button>
            <p>Выплату нужно подтвердить отдельно в табеле. Заявка действует 5 минут.</p>
          </article>
        ))}
      </div>
    </section>
  );
}
