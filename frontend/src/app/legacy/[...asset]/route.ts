import type { NextRequest } from "next/server";
import { fastifyUrl, legacyOrigin } from "@/lib/server-config";

// Только статические файлы старого клиента. Ключ остаётся в origin Next.js.
export async function GET(request: NextRequest) {
  const path = request.nextUrl.pathname.slice("/legacy".length);
  if (!/^\/(index\.html|contract\.json|(?:assets|css|js|vendor)\/(?:[\w-]+\/)*[\w.-]+\.(?:png|webp|svg|jpe?g|woff2|css|js))$/.test(path)) {
    return new Response(null, { status: 404 });
  }
  const response = await fetch(fastifyUrl + path, { redirect: "error", cache: "no-store" });
  if (!response.ok) return new Response(null, { status: response.status });
  const headers = { "content-type": response.headers.get("content-type") || "application/octet-stream" };
  if (path === "/index.html") {
    const html = (await response.text()).replace("</head>", '<script src="/legacy-navigation.js"></script></head>');
    return new Response(html, { headers });
  }
  if (path === "/js/app.js" || path === "/js/screens-account.js") {
    const js = (await response.text()).replaceAll('href="/admin/', 'href="' + legacyOrigin + '/admin/')
      .replaceAll('href="/telegram/', 'href="' + legacyOrigin + '/telegram/');
    return new Response(js, { headers });
  }
  return new Response(response.body, { headers });
}
