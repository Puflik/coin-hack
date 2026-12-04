// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @title LeafEconomy v2 — экономика закрытой сети «Пшик»
/// @notice Единица учёта — целый PSH. Казна, бюджеты программ и эскроу (заказы)
///         учитываются отдельными счетами внутри контракта. После каждой транзакции
///         выполняется инвариант: supply == treasury + fund + reserved + circulating,
///         где circulating — сумма балансов всех адресов. Проверка — audit().
/// @dev Все изменения балансов идут через _credit/_debit и публикуют событие Flow,
///      поэтому история любого адреса восстанавливается по журналу без сторонней базы.
contract LeafEconomy {
    uint public constant VERSION = 2;
    uint public constant MIN_SECONDS = 1800; // минимум участия за программу
    uint public constant DAY_CAP = 21600;    // не более 6 часов в день

    // ---------------------------------------------------------------- роли
    mapping(address => bool) public council;
    address public immutable organizer;
    address public immutable partner;

    // ---------------------------------------------------------------- учёт
    mapping(address => uint) public balance;
    mapping(address => bool) public active;
    mapping(address => bytes32) public memberId;
    mapping(bytes32 => address) public wallet;
    mapping(bytes32 => uint) public earned;
    uint public supply;      // общий выпуск
    uint public treasury;    // свободные средства казны
    uint public fund;        // зарезервированные бюджеты программ
    uint public reserved;    // эскроу заказов
    uint public circulating; // сумма балансов адресов
    mapping(bytes32 => bool) public operations;

    // Виды движений для события Flow
    uint8 constant GRANT = 1;
    uint8 constant TRANSFER = 2;
    uint8 constant REWARD = 3;
    uint8 constant ORDER = 4;
    uint8 constant ORDER_REFUND = 5;
    uint8 constant SALE = 6;

    // ---------------------------------------------------------------- совет
    enum Kind { Mint, Grant, Admit, Suspend, Restore }
    struct Proposal { Kind kind; address who; bytes32 person; uint amount; uint deadline; uint votes; bool executed; }
    Proposal[] public proposals;
    mapping(uint => mapping(address => bool)) public voted;

    // ---------------------------------------------------------------- программы
    struct Program { uint16[4] rate; uint16[4] seats; uint8 dayCount; uint32 dayCap; uint budget; uint left; bool open; }
    Program[] private programs;
    mapping(uint => mapping(bytes32 => uint8)) public roleOf;
    mapping(uint => mapping(bytes32 => bool)) public paid;

    // ---------------------------------------------------------------- каталог
    struct Item { uint price; uint stock; uint check; uint8 sector; }
    Item[] public items;
    uint public discountBudget = 1500;
    struct Order { address buyer; uint item; uint amount; uint rubKop; uint8 stage; uint expiry; }
    Order[] public orders;

    // ---------------------------------------------------------------- события
    event Flow(address indexed account, uint8 indexed kind, int256 delta, uint256 ref);
    event Proposed(uint indexed id, Kind kind, address who, uint amount);
    event Decision(uint indexed id, uint votes, bool executed);
    event Admitted(bytes32 indexed person, address wallet);
    event StatusChanged(address indexed who, bool active);
    event ProgramPublished(uint indexed id, uint budget);
    event Enrolled(uint indexed program, bytes32 indexed person, uint8 role);
    event Withdrawn(uint indexed program, bytes32 indexed person);
    event Reward(bytes32 indexed person, uint indexed program, uint secondsPaid, uint amount, bytes32 evidence);
    event ProgramClosed(uint indexed id, uint returned);
    event Listed(uint indexed item, uint price, uint stock, uint check, uint8 sector);
    event Restocked(uint indexed item, uint stock);
    event Purchase(uint indexed id, address indexed buyer, uint item, uint price, uint rubKop);
    event Resolved(uint indexed id, bool issued);

    constructor(address[4] memory signers, address org, address shop) {
        for (uint i; i < 4; i++) {
            require(signers[i] != address(0) && !council[signers[i]], "council");
            council[signers[i]] = true;
        }
        require(org != address(0) && shop != address(0) && org != shop, "roles");
        organizer = org;
        partner = shop;
    }

    modifier once(bytes32 op) {
        bytes32 k = keccak256(abi.encode(msg.sender, op));
        require(!operations[k], "repeat");
        operations[k] = true;
        _;
    }

    function _credit(address a, uint x, uint8 kind, uint ref) private {
        balance[a] += x;
        circulating += x;
        emit Flow(a, kind, int256(x), ref);
    }

    function _debit(address a, uint x, uint8 kind, uint ref) private {
        require(balance[a] >= x, "funds");
        balance[a] -= x;
        circulating -= x;
        emit Flow(a, kind, -int256(x), ref);
    }


    // ================================================================ совет 3 из 4

    function propose(Kind kind, address who, bytes32 person, uint amount, uint deadline) external returns (uint id) {
        require(council[msg.sender], "auth");
        require(deadline > block.timestamp, "deadline");
        if (kind == Kind.Mint) require(who == address(0) && person == 0 && amount > 0, "args");
        else if (kind == Kind.Grant) require(active[who] && person == 0 && amount > 0, "args");
        else if (kind == Kind.Admit) require(who != address(0) && person != 0 && amount == 0 && memberId[who] == 0 && wallet[person] == address(0), "args");
        else require(memberId[who] != 0 && person == 0 && amount == 0, "args");
        id = proposals.length;
        proposals.push(Proposal(kind, who, person, amount, deadline, 0, false));
        emit Proposed(id, kind, who, amount);
        approve(id);
    }

    function approve(uint id) public {
        Proposal storage p = proposals[id];
        require(council[msg.sender], "auth");
        require(!voted[id][msg.sender], "voted");
        require(!p.executed && block.timestamp < p.deadline, "closed");
        voted[id][msg.sender] = true;
        if (++p.votes == 3) {
            p.executed = true;
            _execute(p, id);
        }
        emit Decision(id, p.votes, p.executed);
    }

    function _execute(Proposal storage p, uint id) private {
        if (p.kind == Kind.Mint) {
            supply += p.amount;
            treasury += p.amount;
        } else if (p.kind == Kind.Grant) {
            require(active[p.who] && treasury >= p.amount, "treasury");
            treasury -= p.amount;
            _credit(p.who, p.amount, GRANT, id);
        } else if (p.kind == Kind.Admit) {
            require(memberId[p.who] == 0 && wallet[p.person] == address(0), "member");
            active[p.who] = true;
            memberId[p.who] = p.person;
            wallet[p.person] = p.who;
            emit Admitted(p.person, p.who);
        } else {
            active[p.who] = p.kind == Kind.Restore;
            emit StatusChanged(p.who, active[p.who]);
        }
    }

    // ================================================================ переводы

    function transfer(address to, uint amount, bytes32 op) external once(op) {
        require(active[msg.sender] && active[to], "inactive");
        require(to != msg.sender && amount > 0, "args");
        _debit(msg.sender, amount, TRANSFER, uint256(uint160(to)));
        _credit(to, amount, TRANSFER, uint256(uint160(msg.sender)));
    }

    // ================================================================ программы и награды

    /// @notice Публикация программы с резервом бюджета: сумма по ролям мест × личный максимум.
    function publish(uint16[4] calldata rate, uint16[4] calldata seats, uint8 dayCount, uint32 dayCap) external returns (uint id) {
        require(msg.sender == organizer, "auth");
        require(dayCount > 0 && dayCount <= 31 && dayCap >= MIN_SECONDS && dayCap <= DAY_CAP && rate[0] == 0 && seats[0] == 0, "args");
        uint budget;
        for (uint r = 1; r < 4; r++) budget += uint(seats[r]) * (uint(rate[r]) * dayCount * dayCap / 3600);
        require(budget > 0 && budget <= treasury, "treasury");
        treasury -= budget;
        fund += budget;
        id = programs.length;
        programs.push(Program(rate, seats, dayCount, dayCap, budget, budget, true));
        emit ProgramPublished(id, budget);
    }

    function enroll(uint id, uint8 role) external {
        Program storage p = programs[id];
        bytes32 m = memberId[msg.sender];
        require(active[msg.sender], "inactive");
        require(p.open, "closed");
        require(role >= 1 && role <= 3 && p.seats[role] > 0, "seats");
        require(roleOf[id][m] == 0, "enrolled");
        p.seats[role]--;
        roleOf[id][m] = role;
        emit Enrolled(id, m, role);
    }

    function withdraw(uint id) external {
        Program storage p = programs[id];
        bytes32 m = memberId[msg.sender];
        uint8 role = roleOf[id][m];
        require(p.open && role > 0 && !paid[id][m], "state");
        p.seats[role]++;
        roleOf[id][m] = 0;
        emit Withdrawn(id, m);
    }

    /// @notice Выплата по подтверждённому табелю: секунды по дням программы, одно округление в конце.
    function settle(uint id, bytes32 m, uint32[] calldata daySeconds, bytes32 evidence) external {
        require(msg.sender == organizer, "auth");
        Program storage p = programs[id];
        require(p.open, "closed");
        uint8 role = roleOf[id][m];
        require(role > 0 && !paid[id][m] && evidence != 0, "state");
        address to = wallet[m];
        require(active[to], "inactive");
        require(daySeconds.length == p.dayCount, "days");
        uint total;
        for (uint i; i < daySeconds.length; i++) {
            require(daySeconds[i] <= p.dayCap, "cap");
            total += daySeconds[i];
        }
        require(total >= MIN_SECONDS, "minimum");
        uint amount = total * p.rate[role] / 3600;
        require(amount <= p.left, "budget");
        paid[id][m] = true;
        p.left -= amount;
        fund -= amount;
        earned[m] += amount;
        _credit(to, amount, REWARD, id);
        emit Reward(m, id, total, amount, evidence);
    }

    /// @notice Закрытие программы: неизрасходованный бюджет возвращается в казну.
    function closeProgram(uint id) external {
        require(msg.sender == organizer, "auth");
        Program storage p = programs[id];
        require(p.open, "closed");
        p.open = false;
        uint back = p.left;
        p.left = 0;
        fund -= back;
        treasury += back;
        emit ProgramClosed(id, back);
    }

    // ================================================================ каталог и заказы

    /// @notice price > 0 — фиксированная цена в PSH; check > 0 — смешанная оплата, чек в копейках.
    function list(uint price, uint stock, uint check, uint8 sector) external returns (uint id) {
        require(msg.sender == partner, "auth");
        require(sector < 3 && (price == 0) != (check == 0), "args");
        id = items.length;
        items.push(Item(price, stock, check, sector));
        emit Listed(id, price, stock, check, sector);
    }

    function restock(uint id, uint stock) external {
        require(msg.sender == partner, "auth");
        items[id].stock = stock;
        emit Restocked(id, stock);
    }

    function setDiscountBudget(uint amount) external {
        require(msg.sender == partner, "auth");
        discountBudget = amount;
    }

    /// @notice Резерв PSH под заказ. Для смешанной оплаты 1 PSH = 1 ₽ скидки, не более 20% чека.
    function order(uint item, uint discount, bytes32 op) external once(op) returns (uint id) {
        Item storage it = items[item];
        require(active[msg.sender], "inactive");
        require(it.stock > 0, "stock");
        uint price;
        uint rub;
        if (it.check > 0) {
            require(discount > 0 && discount <= it.check * 20 / 10000 && discount <= discountBudget, "discount");
            price = discount;
            rub = it.check - 100 * discount;
            discountBudget -= discount;
        } else {
            require(discount == 0, "discount");
            price = it.price;
        }
        it.stock--;
        id = orders.length;
        _debit(msg.sender, price, ORDER, id);
        reserved += price;
        orders.push(Order(msg.sender, item, price, rub, 1, block.timestamp + 7 days));
        emit Purchase(id, msg.sender, item, price, rub);
    }

    /// @notice Партнёр подтверждает выдачу или возврат; покупатель может вернуть PSH после срока.
    function resolve(uint id, bool issue) external {
        Order storage o = orders[id];
        require(o.stage == 1, "stage");
        require(msg.sender == partner || (!issue && msg.sender == o.buyer && block.timestamp >= o.expiry), "auth");
        o.stage = issue ? 2 : 3;
        reserved -= o.amount;
        if (issue) {
            _credit(partner, o.amount, SALE, id);
        } else {
            _credit(o.buyer, o.amount, ORDER_REFUND, id);
            items[o.item].stock++;
            if (items[o.item].check > 0) discountBudget += o.amount;
        }
        emit Resolved(id, issue);
    }

    // ================================================================ чтение

    function audit() external view returns (bool) {
        return supply == treasury + fund + reserved + circulating;
    }

    function counts() external view returns (uint, uint, uint, uint) {
        return (orders.length, programs.length, items.length, proposals.length);
    }

    function program(uint id) external view returns (Program memory) { return programs[id]; }
    function allPrograms() external view returns (Program[] memory) { return programs; }
    function allItems() external view returns (Item[] memory) { return items; }
    function allOrders() external view returns (Order[] memory) { return orders; }
    function allProposals() external view returns (Proposal[] memory) { return proposals; }

    /// @notice Сколько PSH адреса сейчас удерживается в заказах.
    function holdOf(address a) public view returns (uint total) {
        for (uint i; i < orders.length; i++) if (orders[i].buyer == a && orders[i].stage == 1) total += orders[i].amount;
    }

    /// @notice Роли и выплаты участника по всем программам.
    function enrollment(bytes32 m) external view returns (uint8[] memory roles, bool[] memory paidFlags) {
        roles = new uint8[](programs.length);
        paidFlags = new bool[](programs.length);
        for (uint i; i < programs.length; i++) {
            roles[i] = roleOf[i][m];
            paidFlags[i] = paid[i][m];
        }
    }
}
