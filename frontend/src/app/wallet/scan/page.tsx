"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Script from "next/script";
import { getAddress, isAddress } from "ethers";
import { Back, useStudent } from "@/components/wallet/common";
import { Button } from "@/components/ui/button";

declare global {
  interface Window { jsQR?: (pixels: Uint8ClampedArray, width: number, height: number) => { data: string } | null }
}

export default function Scan() {
  const video = useRef<HTMLVideoElement>(null);
  const [ready,setReady] = useState(false);
  const [scanning,setScanning] = useState(false);
  const [error,setError] = useState("");
  const { address } = useStudent();
  const router = useRouter();
  function useAddress(raw: string) {
    const value = raw.trim();
    if (!isAddress(value) || getAddress(value) === getAddress(address)) {
      setError("Нужен адрес другого кошелька из раздела «Получить PSH».");
      return;
    }
    router.replace("/wallet/send?to=" + getAddress(value));
  }

  useEffect(() => {
    if (!scanning) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let stream: MediaStream | undefined;
    async function start() {
      const camera = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      const element = video.current;
      if (cancelled || !element) { camera.getTracks().forEach(t => t.stop()); return; }
      stream = camera;
      element.srcObject = stream;
      await element.play();
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
      canvas.width = 640;
      canvas.height = Math.round(640 * element.videoHeight / element.videoWidth);
      const read = () => {
        if (cancelled) return;
        ctx.drawImage(element, 0, 0, canvas.width, canvas.height);
        const frame = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = window.jsQR?.(frame.data, canvas.width, canvas.height);
        if (code) { setScanning(false); useAddress(code.data); }
        else timer = setTimeout(read, 160);
      };
      read();
    }
    start().catch(() => {
      if (!cancelled) { setScanning(false); setError("Камера недоступна. Введите адрес вручную."); }
    });
    return () => { cancelled = true; clearTimeout(timer); stream?.getTracks().forEach(t => t.stop()); };
  }, [scanning, address]);

  return <div className="container" style={{ maxWidth: 560 }}>
    <Back /><h1>Сканировать адрес</h1>
    <Script src="/legacy/vendor/jsQR.js" onReady={() => setReady(true)}
      onError={() => setError("Сканер недоступен. Введите адрес вручную.")} />
    <div className="card card--glass mt-6 center scan-box">
      {scanning ? <video playsInline muted ref={video} /> : <img src="/assets/mascot/st-wave.webp" width={90} alt="" />}
      <Button disabled={!ready} variant="secondary" onClick={() => { setError(""); setScanning(!scanning); }}>
        {scanning ? "Остановить" : "Включить камеру"}</Button>
      <form className="mt-4" onSubmit={e => {
        e.preventDefault();
        setScanning(false);
        useAddress(String(new FormData(e.currentTarget).get("address")));
      }}>
        <input className="input" aria-label="Адрес получателя" name="address" placeholder="0x…" required />
        <Button className="mt-3">Продолжить</Button>
      </form>
      {error && <p className="mt-3" role="alert">{error}</p>}
    </div>
  </div>;
}
