"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { api, request } from "@/lib/api";
import { date } from "@/lib/student-wallet";
import { useSession } from "@/hooks/use-legacy-base";
import { Confirm, Login, Notice, Page } from "@/components/campus";

const topics: Record<string,string> = { reward: "Начисление за мероприятие", order: "Заказ", transfer: "Перевод", other: "Другое" };
const states: Record<string,string> = { resolved: "Решено", rejected: "Отклонено", waiting_organizer: "Ожидает организатора",
  awaiting_approval: "Ждёт выплаты", already_paid: "Уже выплачено", approved: "Начислено", needs_review: "На ручной проверке" };
const path = "v1/student/appeals";
const appeal = z.object({ id: z.string(), topic: z.string(), status: z.string(), text: z.string(), createdAt: z.number(),
  answer: z.string().nullish(), ref: z.string().nullish(), amount: z.number().nullish(),
  review: z.object({ explanation: z.string().nullish(), model_explanation: z.string().nullish() }).nullish() });

export default function Support() {
  const params = useSearchParams();
  const session = useSession();
  const address = session.data?.address;
  const [topic, setTopic] = useState(params.get("topic") || "other");
  const [sent, setSent] = useState("");
  const cache = useQueryClient();
  const events = useQuery({ queryKey: ["events"], queryFn: ({ signal }) => api.events(signal), enabled: topic === "reward" });
  const list = useQuery({ queryKey: ["appeals", address], enabled: !!address,
    queryFn: ({ signal }) => request(path, appeal.array(), { signal }) });
  return <Page title="Поддержка">
    {session.isPending ? "Загрузка…" : !address ? <Login /> : <>
      <article className="card"><h2>Новое обращение</h2>
        <Confirm key={sent + address} address={address} sign={false} label="Отправить обращение" action={async form => {
          const text = String(form.get("text")).trim();
          if (!text) throw new Error("Опишите, что произошло.");
          const body = { text, topic, ref: String(form.get("ref")).trim(),
            ...(topic === "reward" && { program: Number(form.get("program")) }) };
          const result = await request(path, z.object({ id: z.string() }), { method: "POST", body });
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
          <label className="field">Операция или заказ<input name="ref" className="input" maxLength={240} defaultValue={sent ? "" : params.get("ref") || ""} /></label>
          <label className="field">Что произошло<textarea name="text" className="input" required maxLength={1000} rows={4} /></label>
        </Confirm>
        {sent && <p role="status">Обращение принято.</p>}
      </article>
      <h2 className="mt-8 mb-4">Мои обращения</h2>
      <Notice error={list.error} retry={list.refetch} />
      {list.data?.length === 0 && <p>Обращений пока нет.</p>}
      {list.data?.map(a => <article className="card mt-3" key={a.id}>
        <div className="row-2"><b>{topics[a.topic] || a.topic}</b><span className="badge badge--outline">{states[a.status] || "В работе"}</span></div>
        <p>{a.text}</p><p>{a.answer}</p><p>{a.review?.model_explanation || a.review?.explanation}</p>
        {a.status === "approved" && <p>Начислено {a.amount} PSH</p>}
        <p className="micro muted break-all">{date(a.createdAt)} · {a.id} {a.ref}</p>
      </article>)}
    </>}
  </Page>;
}
