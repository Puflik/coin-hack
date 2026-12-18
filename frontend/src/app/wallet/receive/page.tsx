"use client";

import Link from "next/link";
import Script from "next/script";
import { useEffect, useRef, useState } from "react";
import { Copy as CopyIcon, Share, Wallet } from "lucide-react";
import { Back, Copy, useStudent } from "@/components/wallet/common";

declare global {
  interface Window { PSH?: { qr: { draw(canvas: HTMLCanvasElement, value: string): void } } }
}

export default function Receive() {
  const { address } = useStudent();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [share, setShare] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { setShare(!!navigator.share); }, []);
  return <div className="container" style={{ maxWidth: 560 }}>
    <Back /><h1>Получить PSH</h1>
    <p className="muted mt-2">Покажите QR отправителю или передайте адрес кошелька.</p>
    <div className="qr-box mt-6">
      <Script src="/wallet-qr.js" onReady={() => {
        if (canvas.current) window.PSH?.qr.draw(canvas.current, address);
      }} onError={() => setError("Не удалось построить QR. Скопируйте адрес ниже.")} />
      <canvas className="qr-canvas" ref={canvas} width="264" height="264" role="img" aria-label="QR-код адреса кошелька" />
      <div className="code-line"><Wallet className="icon icon--sm" /><span className="grow addr">{address}</span></div>
      <div className="row gap-3 wrap justify-center">
        <Copy className="btn btn--primary btn--sm" value={address}><CopyIcon className="icon icon--sm" /> Скопировать адрес</Copy>
        {share && <button className="btn btn--ghost btn--sm" onClick={() =>
          navigator.share({ text: address }).catch(e => { if (e.name !== "AbortError") setError("Скопируйте адрес вручную."); })}>
          <Share className="icon icon--sm" /> Поделиться</button>}
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
    <div className="card card--glass mt-6">
      <h3>Проверить поступление</h3>
      <p className="muted small mt-2">Перевод от другого участника появится в истории.</p>
      <Link className="btn btn--soft btn--sm mt-3" href="/wallet/history">Открыть историю</Link>
    </div>
  </div>;
}
