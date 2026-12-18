import { z } from "zod";
import { getAddress, id, Interface } from "ethers";
import { event, product, request } from "./api";
import { walletApi } from "./student-wallet";
import { signReport, signTransaction } from "./wallet";

const abi = new Interface([
  "function enroll(uint256,uint8)", "function withdraw(uint256)", "function transfer(address,uint256,bytes32)",
]);

async function signed(address: string, method: "enroll" | "withdraw" | "transfer", args: unknown[]) {
  const { contract, ...params } = await walletApi.signing();
  return signTransaction(address, { ...params, to: contract, data: abi.encodeFunctionData(method, args) });
}

const report = z.object({
  status: z.string(), submittedAt: z.number().optional(), seconds: z.number(), expected: z.number(), amount: z.number().nullish(),
  intervals: z.array(z.tuple([z.number(), z.number()])).optional(), reason: z.string().nullish(),
});
const details = event.extend({
  organizer: z.string(), rules: z.string(), description: z.string(), enrollment_open: z.boolean(),
  chain_pending: z.unknown(), roles: z.array(z.object({
    position: z.number(), name: z.string(), rate_psh: z.number(), seats: z.number(), available: z.number(),
  })),
  sessions: z.array(z.object({ index: z.number(), start: z.number(), end: z.number() })),
  program_budget: z.object({ reserved: z.number(), remaining: z.number(), open: z.boolean() }).nullable(),
  enrollment: z.object({
    role: z.number(), paid: z.boolean(), checked_in_at: z.string().nullish(), report: report.nullish(),
  }).nullish(),
});
export type EventDetails = z.infer<typeof details>;
const student = "v1/student/";
export const eventsApi = {
  mine: (signal: AbortSignal) => request(student + "events/enrollments", event.array(), { signal }),
  get: (key: string, member: boolean, signal: AbortSignal) =>
    request((member ? student : "v1/") + "events/" + z.uuid().parse(key), details, { signal }),
  async enroll(address: string, item: EventDetails, role: number | null) {
    const program = item.chain_program_id;
    const raw = program == null ? undefined : role === null
      ? await signed(address, "withdraw", [program]) : await signed(address, "enroll", [program, role]);
    return request(student + "events/" + item.id + "/enrollment" + (role === null ? "/withdraw" : ""), z.unknown(), {
      method: role === null ? "POST" : "PUT", body: { role: role ?? undefined, raw_transaction: raw },
    });
  },
  async report(address: string, item: EventDetails, intervals: number[][]) {
    if (item.chain_program_id == null) throw new Error("Программа недоступна.");
    const path = student + "events/" + item.id;
    const { message } = await request(path + "/report-message", z.object({ message: z.string() }),
      { method: "POST", body: { intervals } });
    const signature = await signReport(address, item.chain_program_id, intervals, message);
    return request(path + "/reports", z.unknown(), { method: "POST", body: { intervals, message, signature } });
  },
};

const pickup = { pickup_location: z.string(), pickup_details: z.string().nullish() };
const cart = z.object({ total_psh: z.number(), items: z.array(z.object({
  product_id: z.uuid(), title: z.string(), price_psh: z.number(), stock: z.number(), quantity: z.number(), status: z.string(),
})) });
// PostgreSQL bigint приходит строкой, допускаем только целые значения без потери точности.
const amount = z.union([z.number(), z.string().regex(/^\d+$/)]).transform(Number).pipe(z.number().int().positive());
const order = z.object({
  id: z.uuid(), wallet_address: z.string(), status: z.string(), total_psh: amount, created_at: z.string(),
  picked_up_at: z.string().nullish(), payment_tx_hash: z.string().nullish(),
  payment_receipt: z.object({ block: z.number(), hash: z.string() }).nullish(),
  items: z.array(z.object({ product_id: z.uuid(), title: z.string(), quantity: z.number(), unit_price_psh: z.number(), ...pickup })),
});
const quote = order.extend({ status: z.literal("quoted"), transfer_args: z.tuple([z.string(), amount, z.string()]), expires_at: z.string() });
export type Order = z.infer<typeof order>;
export type Quote = z.infer<typeof quote>;

export const shop = {
  get: (key: string, signal: AbortSignal) => request("v1/products/" + z.uuid().parse(key),
    product.extend({ ...pickup, description: z.string() }), { signal }),
  cart: (signal?: AbortSignal) => request(student + "cart", cart, { signal }),
  quantity: (key: string, quantity: number) => request(student + "cart/" + key, cart,
    quantity ? { method: "PUT", body: { quantity } } : { method: "DELETE", body: {} }),
  checkout: (key: string) => request(student + "cart/checkout", quote, { method: "POST", body: { checkout_id: key } }),
  orders: (signal: AbortSignal) => request(student + "orders", order.array(), { signal }),
  order: (key: string, signal?: AbortSignal) => request(student + "orders/" + z.uuid().parse(key), order, { signal }),
  sign(address: string, purchase: Quote) {
    const [, amount, op] = purchase.transfer_args;
    const total = purchase.items.reduce((sum, item) => sum + item.unit_price_psh * item.quantity, 0);
    if (getAddress(purchase.wallet_address) !== getAddress(address) || op !== id("pshik:cart:" + purchase.id)
        || amount !== total || amount !== purchase.total_psh || Date.parse(purchase.expires_at) <= Date.now()) {
      throw new Error("Проверьте корзину и оформите заказ заново.");
    }
    return signed(address, "transfer", purchase.transfer_args);
  },
  pay: (key: string, raw_transaction: string) => request(student + "orders/" + z.uuid().parse(key) + "/payment",
    order, { method: "POST", body: { raw_transaction } }),
};
