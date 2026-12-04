# Полная ERD «Пшика»

Схема отражает реализацию ветки `integration/pshik`. Имена сущностей в диаграммах описывают логическую модель. Физически сервер хранит записи в SQLite `kv(k TEXT PRIMARY KEY, v TEXT NOT NULL)`, а экономическое состояние — в контракте `LeafEconomy`. Поля с `PK` обозначают идентификаторы сущностей, `FK` — ссылки на другие сущности, `UK` — уникальные значения. Ссылки между JSON-записями и контрактом проверяет код приложения.

## Аккаунты и Telegram · SQLite

```mermaid
erDiagram
    ACCOUNT o|--|| PROFILE : "входит под логином"
    PROFILE o|--o| ADMIN_ACCESS : "получает права"
    PROFILE ||--o| TELEGRAM_LINK : "привязывает Telegram"
    PROFILE ||--o| LINK_CODE : "создаёт код"
    PROFILE ||--o{ SESSION : "открывает сессию"

    ACCOUNT {
        string login PK
        address wallet_address UK
        string proof_hash
        json encrypted_keystore
    }
    PROFILE {
        address wallet_address PK
        bytes32 member_id UK
        string name
        string group
        int joined_at
    }
    ADMIN_ACCESS {
        address wallet_address PK, FK
        string login FK
        int granted_at
    }
    TELEGRAM_LINK {
        int telegram_user_id PK
        address wallet_address FK, UK
    }
    LINK_CODE {
        string code_hash PK
        address wallet_address FK
        int expires_at
    }
    SESSION {
        string session_token PK
        address wallet_address FK
        int expires_at
    }
```

Администратор получает права на зарегистрированный адрес. При входе сервер проверяет подпись кошелька. Сессии живут в памяти процесса, токен передаётся в cookie. Временный код Telegram выдаётся на 10 минут, заменяется при повторной выдаче и удаляется после использования. Адрес связывает профиль, Telegram, администратора и операции кошелька. `member_id` связывает профиль с участием в программах и выплатами.

## Табели, обращения и арбитраж · SQLite

```mermaid
erDiagram
    PROFILE ||--o{ TIMESHEET : "подписывает"
    PROFILE ||--o{ APPEAL : "подаёт"
    PROGRAM ||--o{ TIMESHEET : "задаёт расписание"
    TIMESHEET ||--o{ EVIDENCE : "подтверждает посещение"
    APPEAL ||--o| EVIDENCE : "содержит актуальный снимок"
    APPEAL ||--o| RECOMMENDATION : "получает ответ арбитра"
    APPEAL ||--o| REQUEST_KEY : "создаётся один раз"
    APPEAL ||--o| PAYOUT_CLAIM : "привязывает выплату"
    TIMESHEET ||--o| PAYOUT_CLAIM : "резервируется для дела"
    PROFILE o|--o{ APPEAL : "подтверждает участие"
    PROFILE o|--o{ APPEAL : "одобряет выплату"

    TIMESHEET {
        string key PK
        uint program_id FK
        bytes32 member_id FK
        address wallet_address FK
        uint role
        array intervals
        string signature
        array seconds_per_session
        uint total_seconds
        uint expected_psh
        int submitted_at
        string status
        string reason
        uint amount
        bytes32 settlement_evidence
        string tx_hash
        uint block
        int confirmed_at
    }
    APPEAL {
        uuid id PK
        address wallet_address FK
        string source
        string topic
        string ref
        string text
        string status
        int created_at
        address confirmed_by FK
        int confirmed_at
        int reviewed_at
        address checked_by FK
        address approved_by FK
        int approval_at
        uint amount
        string tx_hash
    }
    EVIDENCE {
        uuid appeal_id PK, FK
        uuid revision
        string timesheet_key FK
        uint program_id FK
        array minutes
        uint hourly_rate
        bool paid
        uint expected_psh
        string timesheet_signature
    }
    RECOMMENDATION {
        uuid appeal_id PK, FK
        string outcome
        string source
        string explanation
        string model_explanation
    }
    REQUEST_KEY {
        string request_hash PK
        string fingerprint
        uuid appeal_id FK
    }
    PAYOUT_CLAIM {
        string timesheet_key PK, FK
        uuid appeal_id FK
    }
```

`TIMESHEET.key` состоит из ID программы и участника. Интервалы в табеле подписывает кошелёк. Администратор привязывает табель к обращению, сохраняя актуальные интервалы в пересчёте на минуты, ставку, подпись, расчёт PSH и признак выплаты. Повторное подтверждение заменяет этот снимок и создаёт новую ревизию. Арбитр сохраняет рекомендацию для актуальной ревизии. Исход обращения и операция выплаты сохраняются при подтверждении администратором.

Обращение может появиться с сайта, из Telegram или при подтверждении табеля организатором. В истории встречаются обращения старого формата со статусом `open` и идентификаторами `S-…`. Поля `confirmed_by`, `checked_by` и `approved_by` хранят адреса участников решения и сохраняются после отзыва прав. Рекомендация и снимок фактов хранятся внутри JSON объекта обращения.

Статусы дела: `in_review`, `awaiting_approval`, `needs_review`, `already_paid`, `paying`, `approved`. Для защиты от повторов API хранит хеш ключа запроса и отпечаток содержимого. Связь между выплатой и делом фиксируется до отправки операции в сеть. При повторной попытке сервер сверяет выплату по программе и участнику.

## Кошельки, программы, магазин и казна · EVM

```mermaid
erDiagram
    WALLET o|--o| MEMBER : "привязан к участнику"
    MEMBER ||--o{ ENROLLMENT : "записывается"
    PROGRAM ||--o{ ENROLLMENT : "принимает участников"
    PROGRAM ||--|{ PROGRAM_ROLE : "содержит ставки и места"
    PROGRAM_ROLE ||--o{ ENROLLMENT : "задаёт роль участия"
    ENROLLMENT ||--o| REWARD : "оплачивается один раз"
    WALLET ||--o{ FLOW : "имеет движения"
    WALLET ||--o{ PURCHASE_ORDER : "оформляет"
    ITEM ||--o{ PURCHASE_ORDER : "входит в заказ"
    PROPOSAL ||--o{ VOTE : "собирает голоса"
    COUNCIL_MEMBER ||--o{ VOTE : "голосует"
    WALLET o|--o{ PROPOSAL : "выступает целью решения"

    WALLET {
        address address PK
        uint balance
        bool active
    }
    MEMBER {
        bytes32 member_id PK
        address wallet_address FK, UK
        uint earned
    }
    PROGRAM {
        uint program_id PK
        uint day_count
        uint day_cap
        uint budget
        uint left
        bool open
    }
    PROGRAM_ROLE {
        uint program_id PK, FK
        uint role PK
        uint rate
        uint seats
    }
    ENROLLMENT {
        uint program_id PK, FK
        bytes32 member_id PK, FK
        uint role FK
        bool paid
    }
    REWARD {
        uint program_id PK, FK
        bytes32 member_id PK, FK
        uint seconds_paid
        uint amount
        bytes32 evidence
        string tx_hash
        uint log_index
    }
    ITEM {
        uint item_id PK
        uint price
        uint stock
        uint check
        uint sector
    }
    PURCHASE_ORDER {
        uint order_id PK
        address buyer FK
        uint item_id FK
        uint amount
        uint rub_kop
        uint stage
        uint expiry
    }
    FLOW {
        string tx_hash PK
        uint log_index PK
        address account FK
        uint kind
        int delta
        uint ref
    }
    PROPOSAL {
        uint proposal_id PK
        string kind
        address who
        bytes32 person
        uint amount
        uint deadline
        uint votes
        bool executed
    }
    COUNCIL_MEMBER {
        address address PK
    }
    VOTE {
        uint proposal_id PK, FK
        address voter PK, FK
    }
    ECONOMY {
        uint supply
        uint treasury
        uint fund
        uint reserved
        uint circulating
        uint discount_budget
        address organizer
        address partner
    }
    OPERATION {
        bytes32 operation_key PK
        bool processed
    }
```

`PROGRAM_ROLE` и `ENROLLMENT` показывают логические связи массивов `rate` / `seats` и отображений `roleOf` / `paid`. Дополнительные поля события `Reward` и журнала `Flow` берутся из квитанций транзакций. Связь с обращением проходит через ключ табеля и хеш транзакции. `Flow.ref` зависит от вида движения, например содержит адрес контрагента для перевода или ID заказа для покупки. Для выдачи и возврата используются события `Purchase` и `Resolved`.

Выпуск PSH равен сумме казны, фондов программ, резерва заказов и средств на балансах. Совет исполняет решение после трёх голосов из четырёх. Контракт хранит обработанные ключи операций. НКИ — товар каталога с ценой 300 PSH. Для НКИ сайт показывает безлимитную доступность. Сервер пополняет остаток при покупке, если он достиг нуля. Контракт хранит обычное числовое значение остатка.

## Физические ключи SQLite

| Ключ | Что хранит |
| --- | --- |
| `login:{login}` | Хеш доказательства входа и зашифрованный кошелёк |
| `alias:{address}` | Обратный индекс кошелька к логину |
| `profile:{addressLower}` | Имя, группа, ID участника и время вступления |
| `admin:{address}` | Логин и время выдачи прав |
| `linked:{telegramId}`, `telegram:{address}` | Два направления поиска привязки |
| `link:{codeHash}`, `link-owner:{address}` | Временный код привязки и обратный индекс |
| `report:{programId}:{memberId}` | Табель и его результат |
| `appeal:{id}` | Обращение, подтверждённые факты, рекомендация и результат |
| `case-request:{hash}` | Ключ повтора запроса, отпечаток тела и ID обращения |
| `payout-case:{timesheetKey}` | ID дела, за которым закреплена выплата |
| `meta` | Начало расписания, время создания, адрес и хеш кода контракта |
| `config` | Служебная конфигурация локального узла |

## Справочники и данные клиента

| Источник | Содержимое и связь |
| --- | --- |
| `web/js/seed.js` | Карточки программ и товаров, расписание, оформление, скрытые позиции, объявления. Порядок программ и товаров соответствует ID контракта. Сессии программы вычисляются относительно `meta.startDay`. |
| `localStorage` браузера | Локальная копия зашифрованного кошелька и профиля, закладки событий, отметки прочтения уведомлений и подписанные операции в ожидании отправки. Уведомления формируются из состояния сайта и истории. |
| Telegram-бот | Состояние диалога в памяти. Пользователя определяет Telegram ID, баланс и историю бот читает из API кошелька. |
| MCP и арбитр | Получают факты подтверждённого дела и записывают рекомендацию через общий API по ID обращения и ревизии. |
