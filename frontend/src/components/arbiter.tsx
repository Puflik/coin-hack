"use client";

import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { MessageCircle, Send, X } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { api, request } from "@/lib/api";
import { date } from "@/lib/student-wallet";
import { useSession } from "@/hooks/use-session";
import { Confirm, Login, Notice } from "@/components/campus";

const topics: Record<string,string> = { reward: "Начисление за мероприятие", order: "Заказ", other: "Другое" };
const states: Record<string,string> = { resolved: "Решено", rejected: "Отклонено", waiting_organizer: "Ожидает организатора",
  paying: "Проверка выплаты", in_review: "На проверке", awaiting_approval: "Ждёт выплаты", already_paid: "Уже выплачено", approved: "Начислено", needs_review: "На ручной проверке" };
const path = "v1/student/appeals";
const appeal = z.object({ id: z.string(), topic: z.string(), status: z.string(), text: z.string(), createdAt: z.number(),
  answer: z.string().nullish(), ref: z.string().nullish(), amount: z.number().nullish(),
  review: z.object({ explanation: z.string().nullish(), model_explanation: z.string().nullish() }).nullish() });

const reply = z.object({ answer:z.string(), context:z.record(z.string(), z.unknown()).nullish() });

function Conversation({ address, onAppeal }: { address:string; onAppeal:(topic:string) => void }) {
  const [lines, setLines] = useState<{mine:boolean; text:string}[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [claimText, setClaimText] = useState("");
  const [claimTopic, setClaimTopic] = useState("other");
  const [missing, setMissing] = useState(false);
  const [program, setProgram] = useState("");
  const claimId = useRef("");
  const cache = useQueryClient();
  const events = useQuery({ queryKey:["events"], queryFn:({signal})=>api.events(signal), enabled:!!address && !!claimText && claimTopic === "reward" });
  const [context, setContext] = useState<z.infer<typeof reply>["context"]>();
  const transcript = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = transcript.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [lines, busy]);
  return <div className="conversation">
    <div className="conversation-log" role="log" ref={transcript}>
      <p>Привет! Я арбитр. Помогу разобраться с балансом, заказом или наградой за участие.</p>
      {lines.map((line,i) => <p key={i} className={line.mine ? "mine" : ""}>{line.text}</p>)}
      {busy && <p>Проверяю…</p>}
    </div>
    {claimText && <div className="card">
      <p>{missing ? "Проверить неполученное начисление по вашему обращению?" : `Создать обращение по теме «${topics[claimTopic]}»?`}</p>
      {claimTopic === "reward" && <label className="field">Мероприятие<select className="input" value={program} onChange={e=>setProgram(e.target.value)}>
        <option value="">Выберите мероприятие</option>
        {events.data?.map(e=>e.chain_program_id != null && <option key={e.id} value={e.chain_program_id}>{e.title}</option>)}
      </select></label>}
      <Notice error={events.error} retry={events.refetch}/>
      <button type="button" className="btn btn--soft btn--sm" disabled={(claimTopic === "reward" && !program) || busy} onClick={async()=>{
        setBusy(true);
        try {
          if (!claimId.current) claimId.current=crypto.randomUUID();
          const result=await request(path,z.object({id:z.string()}),{method:"POST",body:{text:claimText,topic:claimTopic,...(claimTopic === "reward" ? {program:Number(program),confirmedMissing:missing} : {}),ref:"",requestId:claimId.current}});
          setLines(prev=>[...prev,{mine:false,text:`Обращение № ${result.id.slice(0,8)} создано. Статус можно проверить во вкладке «Мои обращения».`}]);
          setClaimText("");setProgram("");claimId.current="";await cache.invalidateQueries({queryKey:["appeals",address]});
        } catch {setLines(prev=>[...prev,{mine:false,text:"Не удалось создать обращение. Повторите попытку."}]);}
        finally {setBusy(false);}
      }}>Подтвердить и создать обращение</button>
      <button type="button" onClick={()=>setClaimText("")}>Отмена</button>
    </div>}
    <button className="btn btn--soft btn--sm" type="button" onClick={() => onAppeal(String(context?.dispute_topic || "other"))}>Подать обращение</button>
    <form className="question" onSubmit={async e => {
      e.preventDefault();
      const question = draft.trim();
      if (!question || busy || !address) return;
      setBusy(true);
      setLines(prev => [...prev,{mine:true,text:question}]);
      setDraft("");
      try {
        const response = await request("v1/student/arbiter/chat",reply,{method:"POST",body:{question,context:context ?? undefined}});
        setContext(response.context);
        const route = response.context?.topic;
        let answer = response.answer;
        if (route === "dispute" && response.context?.dispute_topic === "transfer") {
          setClaimText("");
          answer = "Переводы другим участникам не оспариваются. Проверьте сумму и адрес получателя в истории кошелька.";
        } else if (route === "dispute" && typeof response.context?.dispute_topic === "string" && Object.hasOwn(topics,response.context.dispute_topic)) {
          const nextTopic=response.context.dispute_topic;
          const nextMissing=nextTopic === "reward" && response.context?.reward_subject === "missing";
          claimId.current=""; setClaimText(question); setClaimTopic(nextTopic); setMissing(nextMissing); setProgram("");
          answer = nextTopic === "reward" ? "Выберите мероприятие и подтвердите создание обращения." : "Подтвердите создание обращения по указанной теме.";
        } else if (route === "dispute" || route === "bot_help") {
          answer = "Нажмите «Подать обращение» под сообщениями, выберите тему и опишите ситуацию. " +
            "Для спора о начислении выберите мероприятие. Результат появится во вкладке «Мои обращения».";
        } else if (route === "write_request" || route === "capabilities") {
          answer = "Я могу объяснить баланс и операции. Чтобы проверить выплату, нажмите «Подать обращение». " +
            "Эмитент сверит подтверждённый табель. Спорные случаи рассмотрит администратор.";
        }
        setLines(prev => [...prev,{mine:false,text:answer}]);
      } catch {
        setLines(prev => [...prev,{mine:false,text:"Сейчас я не могу ответить. Попробуйте ещё раз или подайте обращение."}]);
        setDraft(question);
      } finally { setBusy(false); }
    }}>
      <input className="input" aria-label="Вопрос арбитру" placeholder="Напишите вопрос…" required disabled={busy}
        maxLength={1000} value={draft} onChange={e => setDraft(e.target.value)} />
      <button type="submit" className="btn btn--brand" aria-label="Отправить вопрос" disabled={busy || !draft.trim()}><Send size={18}/></button>
    </form>
  </div>;
}

export function Support({ floating = false, visible = true }: { floating?:boolean; visible?:boolean }) {
  const params = useSearchParams();
  const session = useSession();
  const address = session.data?.address;
  const initial = params.get("topic") || "other";
  const [topic, setTopic] = useState(Object.hasOwn(topics, initial) ? initial : "other");
  const [view,setView] = useState(floating ? "Чат" : "Обращение");
  const retry = useRef({input:"",id:""});
  const [sent, setSent] = useState("");
  const cache = useQueryClient();
  const events = useQuery({ queryKey: ["events"], queryFn: ({ signal }) => api.events(signal), enabled: visible && !!address && topic === "reward" && view === "Обращение" });
  const list = useQuery({ queryKey: ["appeals", address], enabled: visible && !!address && view === "Мои обращения", refetchInterval:5000,
    queryFn: ({ signal }) => request(path, appeal.array(), { signal }) });
  return <div className="arbiter-content">
    {session.isPending ? "Загрузка…" : !address ? <Login /> : <>
      <div className="arbiter-tabs">{["Чат","Обращение","Мои обращения"].map(name =>
        <button key={name} type="button" aria-pressed={view === name} onClick={() => setView(name)}>{name}</button>)}</div>
      <div hidden={view !== "Чат"}><Conversation key={address} address={address} onAppeal={value => {
        setTopic(Object.hasOwn(topics,value) ? value : "other"); setView("Обращение");
      }} /></div>
      <div hidden={view !== "Обращение"}>
        <Confirm key={sent + address} address={address} sign={false} label="Отправить обращение" action={async form => {
          const text = String(form.get("text")).trim();
          if (!text) throw new Error("Опишите, что произошло.");
          const body = { text, topic, ref: String(form.get("ref")).trim(),
            ...(topic === "reward" && { program: Number(form.get("program")) }) };
          const input = JSON.stringify([address,body]);
          if (retry.current.input !== input) retry.current = { input, id:crypto.randomUUID() };
          const result = await request(path, z.object({ id: z.string() }), { method: "POST", body:{...body,requestId:retry.current.id} });
          retry.current.input = "";
          setView("Мои обращения");
          setSent(result.id);
          await cache.invalidateQueries({ queryKey: ["appeals", address] });
        }}>
          <label className="field">Тема<select className="input" value={topic} onChange={e => setTopic(e.target.value)}>
            {Object.entries(topics).map(([id,name]) => <option key={id} value={id}>{name}</option>)}</select></label>
          {topic === "reward" && <label className="field">Мероприятие<select required className="input" name="program" defaultValue="">
            <option value="">Выберите мероприятие</option>
            {events.data?.map(e => e.chain_program_id != null && <option key={e.id} value={e.chain_program_id}>{e.title}</option>)}
          </select></label>}
          <Notice error={events.error} retry={events.refetch} />
          <label className="field">Операция или заказ<input name="ref" className="input" maxLength={120} defaultValue={sent ? "" : params.get("ref") || ""} /></label>
          <label className="field">Что произошло<textarea name="text" className="input" required maxLength={1000} rows={4} /></label>
        </Confirm>
      </div>
      {view === "Мои обращения" && <>
      {sent && <p role="status">Обращение № {sent.slice(0,8)} принято.</p>}
      {list.isPending && <p>Загрузка…</p>}
      <Notice error={list.error} retry={list.refetch} />
      {list.data?.length === 0 && <p>Обращений пока нет.</p>}
      {list.data?.map(a => <article className="card mt-3" key={a.id}>
        <div className="row-2"><b>{a.topic === "transfer" ? "Перевод" : topics[a.topic] || a.topic}</b><span className="badge badge--outline">{states[a.status] || "В работе"}</span></div>
        <p className="small muted">№ {a.id.slice(0,8)}</p><p>{a.text}</p><p>{a.answer}</p><p>{a.review?.model_explanation || a.review?.explanation}</p>
        {a.status === "approved" && <p>Начислено {a.amount} PSH</p>}
        <p className="micro muted break-all">{date(a.createdAt)} {a.ref}</p>
      </article>)}</>}
    </>}
  </div>;
}

export function ArbiterButton() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [opened,setOpened] = useState(false);
  return <>
    <button className="arbiter-fab" type="button" title="Чат с арбитром" aria-label="Чат с арбитром"
      aria-haspopup="dialog" onClick={() => {setOpened(true); dialog.current?.showModal();}}>
      <MessageCircle size={26} /></button>
    <dialog className="arbiter-panel" ref={dialog} aria-label="Чат с арбитром" onClose={() => setOpened(false)}
      onClick={e => { if (e.target === dialog.current) dialog.current.close(); }}>
      <div className="arbiter-inner">
        <div className="row-2"><h2>Арбитр</h2>
          <button type="button" aria-label="Закрыть чат" className="btn-icon" onClick={() => dialog.current?.close()}><X/></button>
        </div>
        <Support floating visible={opened} />
      </div>
    </dialog>
  </>;
}
