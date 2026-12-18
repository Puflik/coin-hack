import type { Metadata, Viewport } from "next";
import { Providers } from "./providers";
import { Shell } from "@/components/shell";
import { legacyOrigin } from "@/lib/server-config";
import "./globals.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = {
  title: "Пшик · студенческий кошелёк ИРИТ–РТФ — твой вклад виден",
  icons: { icon: "/assets/mascot/leaf-green.png" },
};
export const viewport: Viewport = { viewportFit: "cover", themeColor: "#FFF6E7" };

export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="ru">
    <head>
      <link rel="stylesheet" href="/assets/fonts/rubik.css" />
      {["tokens", "base", "layout", "components", "screens", "app"].map(name =>
        <link key={name} rel="stylesheet" href={"/css/" + name + ".css"} />)}
    </head>
    <body>
      <a className="skip-link" href="#app">Перейти к содержимому</a>
      <Providers><Shell origin={legacyOrigin}>{children}</Shell></Providers>
    </body>
  </html>;
}
