"use client";

import { Button } from "@/components/ui/button";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return <div className="page container">
    <h1>Не удалось открыть страницу</h1>
    <Button onClick={reset}>Повторить</Button>
  </div>;
}
