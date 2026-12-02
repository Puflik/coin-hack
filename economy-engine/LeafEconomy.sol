// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

// Compact pilot with separate ledger accounts for escrow obligations.
contract LeafEconomy {
    mapping(address=>uint) public balance;
    mapping(address=>bool) public active;
    mapping(address=>bytes32) public memberId;
    mapping(bytes32=>address) public wallet;
    mapping(bytes32=>uint) public earned;
    mapping(address=>bool) public council;
    address public immutable organizer;
    address public immutable partner;
    uint public supply;
    uint public treasury;
    uint public reserved;
    uint public fund;
    uint public constant VERSION=1;
    struct Proposal {address who;bytes32 person;uint amount;uint deadline;uint votes;bool executed;}
    Proposal[] public proposals;
    mapping(uint=>mapping(address=>bool)) public voted;
    mapping(bytes32=>bool) public operations;
    mapping(bytes32=>uint) public role;
    mapping(bytes32=>bool) public paid;
    uint[4] public seats=[uint(0),30,2,0];
    bool public published;
    bool public ended;
    event Movement(address indexed from,address indexed to,uint amount,bytes32 indexed reason);
    event Reward(bytes32 indexed person,uint secondsPaid,uint amount,bytes32 digest);
    event Decision(uint indexed id,bool executed);
    event Purchase(uint indexed id,address indexed buyer,uint item,uint price);
    event Bid(uint indexed lot,address indexed bidder,uint limit,bool demand);
    event Result(uint indexed lot,address winner,uint amount);
    constructor(address[4] memory signers,address org,address shop){
        for(uint i;i<4;i++){require(signers[i]!=address(0)&&!council[signers[i]]);council[signers[i]]=true;}
        organizer=org;partner=shop;
    }
    function propose(address who,bytes32 person,uint amount,uint deadline) external returns(uint id){
        require(council[msg.sender]&&deadline>block.timestamp);
        require(who==address(0)?amount>0 && person==0:(amount==0 ? person!=0 : active[who] && person==0));
        id=proposals.length;proposals.push(Proposal(who,person,amount,deadline,0,false));approve(id);
    }
    function approve(uint id) public {
        Proposal storage p=proposals[id];require(council[msg.sender]&&!voted[id][msg.sender]&&!p.executed&&block.timestamp<p.deadline);
        voted[id][msg.sender]=true;
        if(++p.votes==3){p.executed=true;
            if(p.who==address(0)){supply+=p.amount;treasury+=p.amount;}
            else if(p.amount>0){treasury-=p.amount;balance[p.who]+=p.amount;emit Movement(address(this),p.who,p.amount,bytes32(id));} else{require(!active[p.who]&&wallet[p.person]==address(0));active[p.who]=true;memberId[p.who]=p.person;wallet[p.person]=p.who;}
        }emit Decision(id,p.executed);
    }
    modifier once(bytes32 op){bytes32 k=keccak256(abi.encode(msg.sender,op));require(!operations[k],"repeat");operations[k]=true;_;}
    function transfer(address to,uint amount,bytes32 op) external once(op){
        require(active[msg.sender]&&active[to]&&amount>0);balance[msg.sender]-=amount;balance[to]+=amount;emit Movement(msg.sender,to,amount,op);
    }
    function publish() external{require(msg.sender==organizer&&!published);treasury-=1200;fund=1200;published=true;}
    function enroll(uint r) external{bytes32 m=memberId[msg.sender];require(active[msg.sender]&&published&&!ended&&role[m]==0&&r>0&&r<4&&seats[r]>0);seats[r]--;role[m]=r;}
    function settle(bytes32 m,uint day1,uint day2,bytes32 evidence) external{
        require(msg.sender==organizer&&published&&!ended&&!paid[m]&&role[m]>0&&active[wallet[m]]&&evidence!=0);
        require(day1<=10800&&day2<=10800);uint duration=day1+day2;require(duration>=1800);
        uint r=role[m];uint amount=duration*(r==1?6:r==2?10:14)/3600;
        paid[m]=true;fund-=amount;balance[wallet[m]]+=amount;earned[m]+=amount;emit Reward(m,duration,amount,evidence);
    }
    function closeEvent() external{require(msg.sender==organizer&&published&&!ended);ended=true;treasury+=fund;fund=0;}
    struct Order{address buyer;uint item;uint amount;uint rubKop;uint stage;uint expiry;}
    Order[] public orders;
    uint[4] public stock=[uint(80),40,12,30];
    uint public discountBudget=1500;
    function order(uint item,uint discount,bytes32 op) external once(op) returns(uint id){
        require(active[msg.sender]&&item<4&&stock[item]>0);
        uint price;uint rub;
        if(item==3){require(discount>0&&discount<=50&&discount<=discountBudget);price=discount;rub=25000-100*discount;discountBudget-=discount;}
        else{require(discount==0);price=item==0?10:item==1?20:60;}
        stock[item]--;balance[msg.sender]-=price;reserved+=price;id=orders.length;
        orders.push(Order(msg.sender,item,price,rub,1,block.timestamp+7 days));emit Purchase(id,msg.sender,item,price);
    }
    function resolve(uint id,bool issue) external{
        Order storage o=orders[id];require(o.stage==1);
        require(msg.sender==partner||(!issue&&msg.sender==o.buyer&&block.timestamp>=o.expiry));
        o.stage=issue?2:3;reserved-=o.amount;balance[issue?partner:o.buyer]+=o.amount;
        if(!issue){stock[o.item]++;if(o.item==3)discountBudget+=o.amount;}
        emit Movement(address(this),issue?partner:o.buyer,o.amount,bytes32(id));
    }
    struct Lot{uint kind;uint start;uint end;uint period;uint price;uint runner;uint high;address leader;address demandOwner;uint demand;uint stage;uint empty;}
    Lot[] public lots;
    mapping(bytes32=>uint) public lockedLot;
    mapping(uint=>mapping(bytes32=>uint))public lastLimit;
    mapping(bytes32=>mapping(uint=>bool))public won;
    mapping(uint=>uint[])private sales;
    function startPrice(uint kind) public view returns(uint){
        uint[] storage a=sales[kind];uint n=a.length>5?5:a.length;if(n==0)return kind==0?100:20;
        uint sum;for(uint i=0;i<n;i++)sum+=a[a.length-1-i];return (sum+n-1)/n;
    }
    function createLot(uint kind) external{require(msg.sender==partner&&kind<2);_lot(kind,startPrice(kind),0);}
    function _lot(uint k,uint start,uint empty) private{
        uint end=((block.timestamp+5 hours)/1 days+1)*1 days-5 hours;
        lots.push(Lot(k,start,end,(end+5 hours)/28 days,start,0,0,address(0),address(0),0,1,empty));
    }
    function bid(uint id,uint limit) external{
        Lot storage l=lots[id];bytes32 m=memberId[msg.sender];
        require(active[msg.sender]&&msg.sender!=partner&&l.stage==1&&block.timestamp<l.end);
        require(l.kind!=0||!won[m][l.period]);require(limit>=(l.kind==0?100:20)&&balance[msg.sender]+(l.leader==msg.sender?l.high:l.demandOwner==msg.sender?l.demand:0)>=limit);
        require(limit>lastLimit[id][m]&&(l.kind!=0||lockedLot[m]==0||lockedLot[m]==id+1));
        require(limit<l.start||limit>=l.price);lastLimit[id][m]=limit;
        if(l.leader==msg.sender){balance[msg.sender]-=limit-l.high;reserved+=limit-l.high;l.high=limit;emit Bid(id,msg.sender,limit,false);return;}
        if(l.demandOwner==msg.sender){balance[msg.sender]+=l.demand;reserved-=l.demand;l.demand=0;l.demandOwner=address(0);if(l.kind==0)lockedLot[m]=0;}
        if(limit<l.start){
            if(limit>l.demand){if(l.demand>0){if(l.kind==0)lockedLot[memberId[l.demandOwner]]=0;balance[l.demandOwner]+=l.demand;reserved-=l.demand;}if(l.kind==0)lockedLot[m]=id+1;l.demandOwner=msg.sender;l.demand=limit;balance[msg.sender]-=limit;reserved+=limit;}
        }else if(limit>l.high){
            if(l.high>0){if(l.kind==0)lockedLot[memberId[l.leader]]=0;balance[l.leader]+=l.high;reserved-=l.high;l.runner=l.high;}
            if(l.kind==0)lockedLot[m]=id+1;l.leader=msg.sender;l.high=limit;balance[msg.sender]-=limit;reserved+=limit;
        }else if(limit>l.runner)l.runner=limit;
        if(l.runner>0)l.price=l.runner==l.high?l.high:l.runner+1;
        emit Bid(id,msg.sender,limit,limit<l.start);
    }
    function finish(uint id) external{
        Lot storage l=lots[id];require(l.stage==1&&block.timestamp>=l.end);
        if(l.demand>0){if(l.kind==0)lockedLot[memberId[l.demandOwner]]=0;balance[l.demandOwner]+=l.demand;reserved-=l.demand;}
        if(l.leader!=address(0)&&(l.kind!=0||!won[memberId[l.leader]][l.period])){
            if(l.kind==0){won[memberId[l.leader]][l.period]=true;lockedLot[memberId[l.leader]]=0;}
            balance[l.leader]+=l.high-l.price;reserved-=l.high-l.price;l.stage=2;emit Result(id,l.leader,l.price);
        }else{
            if(l.high>0){if(l.kind==0)lockedLot[memberId[l.leader]]=0;balance[l.leader]+=l.high;reserved-=l.high;}
            uint next=l.start;uint empty=l.empty+1;
            if(l.demand>0||empty>=2){next=(next*9+9)/10;if(next<l.demand)next=l.demand;uint floor=l.kind==0?100:20;if(next<floor)next=floor;empty=0;}
            l.stage=4;_lot(l.kind,next,empty);emit Result(id,address(0),0);
        }
    }
    function deliver(uint id,bool issue) external{Lot storage l=lots[id];require(msg.sender==partner&&l.stage==2);
        l.stage=issue?3:5;reserved-=l.price;balance[issue?partner:l.leader]+=l.price;
        if(issue)sales[l.kind].push(l.price);else if(l.kind==0)won[memberId[l.leader]][l.period]=false;
    }
    function counts() external view returns(uint,uint){return(orders.length,lots.length);}
}


