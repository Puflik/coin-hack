"use client";

import { useEffect, useRef, useState } from "react";
import Script from "next/script";
import { z } from "zod";
import { request } from "@/lib/api";
import { useSession } from "@/hooks/use-legacy-base";
import { Login, Notice, Page } from "@/components/campus";
import { Button } from "@/components/ui/button";

export default function StudentQr() {
  const session = useSession();
  return <Page title="Мой QR-код">{session.isPending ? "Загрузка…" :
    session.data ? <Code key={session.data.address} /> : <Login />}</Page>;
}

function Code() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ready,setReady] = useState(false);
  const [left,setLeft] = useState(0);
  const [error,setError] = useState<unknown>();
  const [version,refresh] = useState(0);
  useEffect(() => {
    if (!ready) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function generate() {
      setLeft(0);
      setError(undefined);
      try {
        const code = await request("v1/student/qr", z.object({ token: z.string(), expires_at: z.string() }),
          { method: "POST", body: {}, signal: controller.signal });
        if (!canvas.current || controller.signal.aborted) return;
        window.PSH!.qr.draw(canvas.current, code.token);
        function tick() {
          const seconds = Math.ceil((Date.parse(code.expires_at) - Date.now()) / 1000);
          if (seconds <= 1) { void generate(); return; }
          setLeft(seconds);
          timer = setTimeout(tick, 1000);
        }
        tick();
      } catch (reason) { if (!controller.signal.aborted) setError(reason); }
    }
    void generate();
    return () => { clearTimeout(timer); controller.abort(); };
  }, [version, ready]);
  return <article className="card center mx-auto" style={{ maxWidth: 480 }}>
    <Script src="/wallet-qr.js" onReady={() => setReady(true)} onError={() => setError(new Error("Не удалось загрузить QR."))} />
    <p>Покажите код организатору на мероприятии или при получении заказа.</p>
    <canvas ref={canvas} width="520" height="520" hidden={!left} aria-label="QR-код студента"
      style={{ width: "100%", maxWidth: 352, height: "auto" }} />
    <Notice error={error} />
    {!error && <p className="muted small">{left ? "Обновление через " + left + " с" : "Обновляем код…"}</p>}
    <Button className="mt-4" variant="secondary" disabled={!left && !error} onClick={() => refresh(v => v + 1)}>Обновить код</Button>
  </article>;
}
