import { z } from "zod";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

type Options = { method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown; signal?: AbortSignal };

export async function request<T>(path: string, schema: z.ZodType<T>, options: Options = {}): Promise<T> {
  const { method = "GET", signal, body } = options;
  const response = await fetch("/api/" + path, {
    method, signal, credentials: "same-origin", cache: "no-store",
    ...(body !== undefined && { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  const data = response.status === 204 ? undefined : await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(response.status, data?.code ?? "request_failed", data?.message ?? "Ошибка запроса");
  }
  return schema.parse(data);
}

const card = z.object({ id: z.uuid(), title: z.string(), photo_url: z.string().nullable() });
export const event = card.extend({
  location: z.string(), starts_at: z.iso.datetime({ offset: true }), ends_at: z.iso.datetime({ offset: true }),
  chain_program_id: z.number().nullable(),
});
export const product = card.extend({ category: z.string(), price_psh: z.number(), stock: z.number() });
export const profile = z.object({ address: z.string(), memberId: z.string().optional(), login: z.string().optional(), name: z.string(), group: z.string().nullish() });

export const api = {
  events: (signal?: AbortSignal) => request("v1/events", event.array(), { signal }),
  products: (signal?: AbortSignal) => request("v1/products", product.array(), { signal }),
  wallet: (signal?: AbortSignal) => request("v1/student/wallet", z.object({
    available: z.number(), reserved: z.number(),
  }), { signal }),
  async me(signal?: AbortSignal) {
    try {
      return await request("v1/auth/me", profile, { signal });
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return null;
      throw error;
    }
  },
};
