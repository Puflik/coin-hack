import type { NextRequest } from "next/server";
import { forward } from "@/lib/proxy";

async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const receipt = /^\/api\/v1\/student\/transactions\/0x[a-fA-F0-9]{64}:[0-9]+$/.test(pathname);
  if (!receipt && !/^\/api\/v1\/(events|products|auth|student|admin)(\/[\w-]+)*$/.test(pathname)) {
    return Response.json({ code: "not_found" }, { status: 404 });
  }

  return forward(request);
}

export { proxy as GET, proxy as POST, proxy as PUT, proxy as PATCH, proxy as DELETE };
