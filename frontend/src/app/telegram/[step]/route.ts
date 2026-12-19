import type { NextRequest } from "next/server";
import { frontendOrigin } from "@/lib/server-config";

// Only forward the wallet session and the short-lived pairing cookie.
async function pairing(req: NextRequest) {
  const path = req.nextUrl.pathname;
  const post = req.method === "POST";
  if (post ? !/^\/telegram\/(pair|check|confirm)$/.test(path) : path !== "/telegram/login")
    return new Response(null, { status: 404 });
  if (post && (req.headers.get("origin") !== frontendOrigin ||
      req.headers.get("content-type") !== "application/x-www-form-urlencoded"))
    return new Response(null, { status: 403 });
  if (!req.cookies.has("pshik_session")) return Response.redirect(frontendOrigin + "/login", 303);
  const cookie = ["pshik_session", "pshik_local_pair", "__Secure-pshik_tg"].map(name => req.cookies.get(name))
    .filter(Boolean).map(item => item!.name + "=" + item!.value).join("; ");
  try {
    const response = await fetch((process.env.TELEGRAM_LOGIN_URL || "http://127.0.0.1:4185") + path, {
      method: req.method, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(12000),
      headers: { cookie, origin: frontendOrigin, "content-type": "application/x-www-form-urlencoded" },
      ...(post && { body: req.body, duplex: "half" }),
    });
    const headers = new Headers({ "cache-control": "no-store" });
    for (const key of ["content-type", "content-security-policy", "referrer-policy", "x-content-type-options"]) {
      const value = response.headers.get(key);
      if (value) headers.set(key, value);
    }
    for (const value of response.headers.getSetCookie())
      if (value.startsWith("pshik_local_pair=") || value.startsWith("__Secure-pshik_tg=")) headers.append("set-cookie", value);
    return new Response(response.body, { status: response.status, headers });
  } catch {
    return new Response('<meta charset="utf-8"><p>Бот пока недоступен. Повторите позже.</p><a href="/profile">В профиль</a>',
      { status: 503, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
  }
}
export { pairing as GET, pairing as POST };
