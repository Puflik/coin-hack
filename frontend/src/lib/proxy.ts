import type { NextRequest } from "next/server";
import { fastifyUrl, frontendOrigin, legacyOrigin } from "@/lib/server-config";

export async function forward(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  // Fastify принимает только собственный Origin. Сначала проверяем источник здесь.
  const origin = request.headers.get("origin");
  if (((origin !== null || request.method !== "GET") && origin !== frontendOrigin)
      || request.headers.get("sec-fetch-site") === "cross-site") {
    return Response.json({ code: "forbidden" }, { status: 403 });
  }

  const headers = new Headers({ origin: legacyOrigin });
  const cookie = request.headers.get("cookie");
  if (cookie) headers.set("cookie", cookie);
  const hasBody = request.body !== null && request.headers.get("content-length") !== "0";
  if (hasBody) {
    if (request.headers.get("content-type")?.split(";")[0] !== "application/json") {
      return Response.json({ code: "json_required" }, { status: 415 });
    }
    headers.set("content-type", "application/json");
  }

  try {
    const upstream = await fetch(fastifyUrl + pathname + search, {
      method: request.method, headers, cache: "no-store", redirect: "error",
      ...(hasBody && { body: request.body, duplex: "half" }),
    });
    const output = new Headers({ "cache-control": "no-store", "content-type": "application/json" });
    for (const value of upstream.headers.getSetCookie()) output.append("set-cookie", value);
    return new Response(upstream.body, { status: upstream.status, headers: output });
  } catch {
    return Response.json({ code: "backend_unavailable", message: "Сервер временно недоступен" }, { status: 502 });
  }
}
