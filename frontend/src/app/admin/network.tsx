import { date, useData } from "./client";

type Member = { name: string; address: string; balance: number; active: boolean };
export function Network() {
  const { data, error } = useData<{ members: Member[]; partnerBalance: number }>("/network");
  if (!data) return error || "Загрузка…";
  return (
    <>
      <h2>Участники, казна и сеть</h2>
      <p>
        Участников в снимке: {data.members.length}. Средства партнёра: {data.partnerBalance} PSH.
      </p>
      <div className="list">
        {data.members.map((m) => (
          <article key={m.address}>
            <h3>{m.name}</h3>
            <p>{m.address}</p>
            <p>
              {m.balance} PSH · {m.active ? "Допущен" : "Приостановлен"}
            </p>
          </article>
        ))}
      </div>
    </>
  );
}

const kinds: Record<string, string> = {
  transfer: "Перевод",
  "order-payment": "Оплата заказа",
  grant: "Начисление из казны",
  reward: "Награда за участие",
  mint: "Выпуск PSH",
  order: "Резерв заказа",
  "order-refund": "Возврат за заказ",
  sale: "Выручка за заказ",
  "program-reserve": "Резерв программы",
  "program-release": "Возврат резерва в казну",
};
type Operation = {
  kind: string;
  amount: number;
  time: number;
  block: number;
  hash: string;
  order_id?: string;
  reference?: string;
  movements: { delta: number; name: string; address: string }[];
};
type Filter = { params: URLSearchParams };
export function Transactions({ params }: Filter) {
  const search = new URLSearchParams();
  for (const key of ["kind", "wallet", "cursor"]) {
    const v = params.get(key);
    if (v) search.set(key, v);
  }
  const { data, error } = useData<{ items: Operation[]; next_cursor?: string }>("/transactions?" + search);
  const next = new URLSearchParams(search);
  if (data?.next_cursor) next.set("cursor", data.next_cursor);
  return (
    <>
      <h2>Журнал операций</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const query = new URLSearchParams();
          new FormData(e.currentTarget).forEach((value, k) => {
            if (value) query.set(k, String(value));
          });
          location.hash = "transactions?" + query;
        }}
      >
        <div className="grid">
          <label>
            Тип операции
            <select name="kind" defaultValue={search.get("kind") || ""}>
              <option value="">Все операции</option>
              {Object.entries(kinds).map(([v, label]) => (
                <option key={v} value={v}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Адрес кошелька
            <input name="wallet" pattern="0x[0-9a-fA-F]{40}" defaultValue={search.get("wallet") || ""} />
          </label>
        </div>
        <div className="actions">
          <button>Применить фильтры</button>
          <a href="#transactions">Сбросить</a>
        </div>
      </form>
      {!data ? (
        error || "Загрузка…"
      ) : !data.items.length ? (
        "Здесь пока нет записей."
      ) : (
        <div className="list">
          {data.items.map((o, i) => (
            <article key={i}>
              <h3>
                {kinds[o.kind] || o.kind} · {o.amount} PSH
              </h3>
              <p>
                {date(o.time * 1000)} ·{" "}
                <a href={"#explorer?block=" + o.block + "&tx=" + o.hash}>Блок {o.block}</a>
              </p>
              {o.order_id && (
                <p>
                  Заказ <code>{o.order_id}</code>
                </p>
              )}
              {["program-reserve", "program-release", "reward"].includes(o.kind) && (
                <p>Программа №{o.reference}</p>
              )}
              {o.movements.map((m, j) => (
                <p key={j}>
                  {m.delta > 0 ? "+" : "−"}
                  {Math.abs(m.delta)} PSH · {m.name} · <code>{m.address}</code>
                </p>
              ))}
              <code>{o.hash}</code>
            </article>
          ))}
        </div>
      )}
      {data?.next_cursor && <a href={"#transactions?" + next}>Более ранние операции</a>}
    </>
  );
}
type Block = {
  number: number;
  hash: string;
  time: number;
  txs: { hash: string; method: string; status: boolean; from: string; fromName: string; args?: string }[];
};
export function Explorer({ params }: Filter) {
  const block = params.get("block");
  const { data, error } = useData<{ chainId: number; head: number; contract: string; blocks: Block[] }>(
    "/network/blocks" + (block ? "?before=" + encodeURIComponent(block) : ""),
  );
  const oldest = data?.blocks.at(-1)?.number ?? 0;
  return (
    <>
      <h2>Обозреватель блоков</h2>
      {data && (
        <p className="network-context">
          Сеть {data.chainId} · высота {data.head} · контракт <code>{data.contract}</code>
        </p>
      )}
      <form
        data-block-search=""
        onSubmit={(e) => {
          e.preventDefault();
          location.hash = "explorer?block=" + new FormData(e.currentTarget).get("block");
        }}
      >
        <div className="actions">
          <label>
            Номер блока
            <input name="block" type="number" min="0" max={data?.head} required defaultValue={block || ""} />
          </label>
          <button>Перейти к блоку</button>
          <a href="#explorer" onClick={(e) => e.currentTarget.closest("form")?.reset()}>
            Сбросить фильтр
          </a>
        </div>
      </form>
      {!data ? (
        error || "Загрузка…"
      ) : (
        <div className="list">
          {data.blocks.map((b) => (
            <article key={b.hash}>
              <h3>Блок {b.number}</h3>
              <p>
                {date(b.time * 1000)} · <code>{b.hash}</code>
              </p>
              {b.txs.length
                ? b.txs.map((t) => (
                    <div
                      key={t.hash}
                      className="chain-entry"
                      data-highlight={t.hash === params.get("tx") || undefined}
                    >
                      <p>
                        <b>{t.method}</b> · {t.status ? "Подтверждена" : "Отклонена"}
                      </p>
                      <p>
                        {t.fromName} · <code>{t.from}</code>
                      </p>
                      {t.args && <p>{t.args}</p>}
                      <code>{t.hash}</code>
                    </div>
                  ))
                : "Пустой блок."}
            </article>
          ))}
        </div>
      )}
      {oldest > 0 && <a href={"#explorer?block=" + (oldest - 1)}>Более ранние блоки</a>}
    </>
  );
}
