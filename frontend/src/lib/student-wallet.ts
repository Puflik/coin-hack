import { z } from "zod";
import { request } from "./api";

const address = z.string().regex(/^0x[0-9a-f]{40}$/i);
const balance = z.object({
  address, active: z.boolean(), available: z.number(), reserved: z.number(),
  total: z.number(), earned: z.number(), expected: z.number(),
  peers: z.array(z.object({ address, name: z.string(), group: z.string(), active: z.boolean() })),
});
const entry = z.object({
  id: z.string(), tx: z.string(), block: z.number(), time: z.number(), kind: z.string(),
  status: z.enum(["reserved", "confirmed"]), delta: z.number(), ref: z.number(),
  counterpartyName: z.string().optional(), counterparty: address.optional(), orderId: z.string().optional(),
  reward: z.object({ title: z.string().nullish(), role: z.string().nullish(),
    seconds: z.number().nullish(), rate: z.number().nullish() }).optional(),
});
export type Entry = z.infer<typeof entry>;
export type Balance = z.infer<typeof balance>;
const dashboard = z.object({
  wallet: balance, transactions: entry.array(),
  events: z.array(z.object({ id: z.string(), title: z.string(), starts_at: z.string() })),
  pending_reports: z.array(z.object({ program: z.number(), title: z.string(), expected: z.number() })),
});
const params = z.object({
  chainId: z.literal(734903), nonce: z.number().int().nonnegative(), gasPrice: z.literal(0),
  gasLimit: z.literal(3000000), type: z.literal(0),
});
const prepared = params.extend({ to: address, data: z.string() });
export type PreparedTransfer = z.infer<typeof prepared>;
const root = "v1/student/";
export const walletApi = {
  dashboard: (signal: AbortSignal) => request(root + "dashboard", dashboard, { signal }),
  balance: (signal: AbortSignal) => request(root + "wallet", balance, { signal }),
  history: async (signal: AbortSignal) => {
    const items: Entry[] = [];
    let total = 0;
    do {
      const page = await request(root + "transactions?limit=100&offset=" + items.length,
        z.object({ total: z.number(), items: entry.array() }), { signal });
      if (!page.items.length) break;
      total = page.total;
      items.push(...page.items);
    } while (items.length < total);
    return [...new Map(items.map(item => [item.id, item])).values()];
  },
  receipt: (id: string, signal: AbortSignal) => request(root + "transactions/" + id, entry, { signal }),
  signing: () => request(root + "wallet/signing", params.extend({ contract: address })),
  prepare: (to: string, amount: number) => request(root + "transfers/prepare", prepared,
    { method: "POST", body: { to, amount } }),
  submit: (raw: string) => request(root + "transfers/submit",
    z.object({ hash: z.string(), status: z.number(), block: z.number() }),
    { method: "POST", body: { raw_transaction: raw } }),
};

export const short = (value: string) => value.slice(0, 8) + "…" + value.slice(-6);
export const money = (value: number) => value.toLocaleString("ru-RU") + " PSH";
export const date = (seconds: number, style: "month" | "day" | "full" = "full") =>
  new Date(seconds * 1000).toLocaleString("ru-RU", {
    timeZone: "Asia/Yekaterinburg", year: "numeric", month: "long",
    ...(style !== "month" && { day: "numeric" }),
    ...(style === "full" && { hour: "2-digit", minute: "2-digit" }),
  });
