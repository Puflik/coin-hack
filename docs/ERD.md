# Пшик · ER-диаграмма (ERD)

Схема данных итогового проекта после интеграции (вариант 1: база `feture/ai_agent` +
рабочий REST API и MCP из `engine`). Визуальная версия — `ERD.svg` рядом с этим файлом.

## Диаграмма

```mermaid
erDiagram
    TelegramChat ||--|| TelegramLink : "привязка (1:1)"
    TelegramLink  }o--|| Member       : "владелец (N:1)"
    Member        ||--|| Profile      : "профиль (1:1)"
    Member        ||--o{ Program      : "запись / Enrollment (1:N)"
    Program       ||--o{ Report       : "табели (1:N)"
    Member        ||--o{ Report       : "сдаёт (1:N)"
    Report        ||--|| Reward       : "выплата (1:1, разово)"
    Member        ||--o{ Reward       : "получает (1:N)"
    Member        ||--o{ Appeal       : "обращение (1:N)"
    Appeal        ||--|| Report       : "по табелю (1:1)"
    Appeal        ||--|| ArbiterDecision : "решение (1:1)"
    Appeal        }o--|| Arbiter      : "рассматривает (N:1)"
    MCP           ||--o{ Appeal       : "читает случаи (1:N)"
    Member        ||--o{ Order        : "заказ (1:N)"
    Item          ||--o{ Order        : "позиция (1:N)"
    Member        ||--o{ Flow         : "движение PSH (1:N)"
    Reward        ||--|| Flow         : "журнал (1:1)"
    Order         ||--|| Flow         : "журнал (1:1)"
    Proposal      ||--o{ Flow         : "mint / grant (1:N)"

    TelegramChat {
        string telegram_id PK
        string chat_id
        string linked_wallet
    }
    Member {
        string address PK
        string memberId
        string status "active | suspended"
    }
    Profile {
        string address FK_Member
        string name
        string group
        int    joinedAt
    }
    TelegramLink {
        string telegram_id PK
        string owner FK_Member
        string code
        int    until
    }
    Program {
        int    programId PK
        int    rate[4]   "ставка по ролям"
        int    seats[4]  "места по ролям"
        int    budget
    }
    Report {
        string key PK
        int    programId FK_Program
        string memberId  FK_Member
        int    seconds
        string status    "pending|paid|rejected|review"
        string tx
    }
    Reward {
        int    programId FK_Program
        string memberId  FK_Member
        int    amount
        string evidence  "keccak256(JSON)"
        string tx
    }
    Appeal {
        string id PK
        string address FK_Member
        string topic
        string status "in_review|awaiting_approval|needs_review|already_paid|approved"
        int    amount
    }
    ArbiterDecision {
        string appealId FK_Appeal
        string outcome  "recommend_payment|already_paid|needs_review"
        string source   "stub|gigachat|external"
        string explanation
    }
    Arbiter {
        string source
        string outcome
        string explanation
    }
    MCP {
        string tools   "list_cases|get_evidence|submit_recommendation"
        string transport "stdio"
    }
    Item {
        int    itemId PK
        int    price
        int    stock
        int    sector
    }
    Order {
        int    orderId PK
        string buyer  FK_Member
        int    itemId FK_Item
        int    amount
        string stage  "reserved|issued|refunded"
    }
    Flow {
        string tx
        string account FK_Member
        string kind "grant|transfer|reward|order|order-refund|sale"
        int    delta
        int    block
    }
    Proposal {
        int    proposalId PK
        string kind  "Mint|Grant|Admit|Suspend|Restore"
        string who
        int    amount
        int    votes
    }
```

## Легенда и пояснения

- **PK** — первичный ключ, **FK_*** — внешний ключ на соответствующую сущность.
- **Акторы/сервисы (слева)** живут вне блокчейна: Telegram-бот привязывает чат к
  кошельку через `TelegramLink`; `Arbiter` (GigaChat/stub) выносит решение по спору;
  `MCP` — агент-интерфейс к случаям арбитра (инструменты `list_cases`, `get_evidence`,
  `submit_recommendation`).
- **Ядро домена (центр)** — то, что хранится вне цепочки (профили, табели, обращения)
  и то, что разворачивается в контракте `LeafEconomy` (`Program`, `Item`, `Order`,
  `Reward`). Связь «участник → программа» реализована через `Enrollment`
  (пара programId/memberId, роль и флаг выплаты) — на схеме показана как `Member ||--o{ Program`.
- **Блокчейн/журнал (справа)** — всё денежное движение фиксируется событием `Flow`
  (история адреса восстанавливается по журналу), а `Proposal` — решения совета
  (выпуск в казну, выплата, допуск), меняющие предложение через `mint/grant`.
- **Нормы спора** (то, что проверяет арбитр): `Appeal` ссылается на `Report` (табель);
  `ArbiterDecision` — итог (рекомендовать выплату / уже выплачено / на ручную проверку).
  Повторное подтверждение по тому же `evidence` не создаёт второй выплаты.

## Интеграция (вариант 1)

```
сайт/узел сети ──▶ REST API (api.mjs) ──▶ JSON-KV хранилище
                        │  /api/v1/* (реальные кошельки)
                        │
Telegram-бот ──────────┘ (HACK_COIN_API_URL → Пшик)
Арбитр ◀── push POST /internal/pshik/review (факты табеля)
MCP-сервер ──▶ GET/POST /api/v1/arbiter/cases/* (чтение случаев + рекомендация)
```

`node:sqlite` заменяется на JSON-KV; бот подключается к Пшику (реальные данные),
а не к демо-кошелькам арбитра.
