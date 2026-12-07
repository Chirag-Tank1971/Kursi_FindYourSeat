import { z } from 'zod';

const orderSchema = z.object({
  id: z.string().min(1),
  amount: z.number().int(),
  currency: z.string(),
  receipt: z.string(),
});
const refundSchema = z.object({
  id: z.string().min(1),
  payment_id: z.string().min(1),
  amount: z.number().int(),
  status: z.enum(['pending', 'processed', 'failed']),
});
const paymentSchema = z.object({
  id: z.string().min(1),
  order_id: z.string().min(1),
  amount: z.number().int().positive(),
  currency: z.string().length(3),
  status: z.string(),
});

/** Only exposes provider API operations; orchestration and recovery live in workers. */
export class RazorpayProvider {
  constructor(
    private readonly keyId: string,
    private readonly keySecret: string,
    private readonly transport: typeof fetch = fetch,
  ) {}

  async createOrder(
    amount: number,
    currency: string,
    receipt: string,
  ): Promise<z.infer<typeof orderSchema>> {
    const response = await this.call('/orders', { amount, currency, receipt });
    const order = orderSchema.parse(response);
    if (order.amount !== amount || order.currency !== currency || order.receipt !== receipt)
      throw new Error('Provider order response does not match request');
    return order;
  }

  /** Recover an order after an uncertain create response using its unique receipt. */
  async findOrder(receipt: string): Promise<z.infer<typeof orderSchema> | null> {
    for (let skip = 0; skip < 5000; skip += 100) {
      const query = new URLSearchParams({ receipt, count: '100', skip: String(skip) });
      const collection = z
        .object({ items: z.array(orderSchema) })
        .parse(await this.get(`/orders?${query.toString()}`));
      const match = collection.items.find((order) => order.receipt === receipt);
      if (match) return match;
      if (collection.items.length < 100) return null;
    }
    throw new Error('Provider order search exceeded safety limit');
  }

  async listOrderPayments(orderId: string): Promise<z.infer<typeof paymentSchema>[]> {
    const result: z.infer<typeof paymentSchema>[] = [];
    for (let skip = 0; skip < 5000; skip += 100) {
      const collection = z
        .object({ items: z.array(paymentSchema) })
        .parse(
          await this.get(`/orders/${encodeURIComponent(orderId)}/payments?count=100&skip=${skip}`),
        );
      if (collection.items.some((payment) => payment.order_id !== orderId))
        throw new Error('Provider returned payment for another order');
      result.push(...collection.items);
      if (collection.items.length < 100) return result;
    }
    throw new Error('Provider payment search exceeded safety limit');
  }

  /** The same refund ID and body must be used on every retry. */
  async refund(
    paymentId: string,
    amount: number,
    refundId: string,
  ): Promise<z.infer<typeof refundSchema>> {
    if (!/^[A-Za-z0-9_-]{10,}$/.test(refundId)) throw new Error('Invalid refund idempotency key');
    const response = await this.call(
      `/payments/${encodeURIComponent(paymentId)}/refund`,
      { amount },
      { 'X-Refund-Idempotency': refundId },
    );
    const refund = refundSchema.parse(response);
    if (refund.payment_id !== paymentId || refund.amount !== amount)
      throw new Error('Provider refund response does not match request');
    return refund;
  }

  private async call(
    path: string,
    body: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<unknown> {
    return this.request(path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...extraHeaders,
      },
      body: JSON.stringify(body),
    });
  }

  private async get(path: string): Promise<unknown> {
    return this.request(path, { method: 'GET' });
  }

  private async request(path: string, options: RequestInit): Promise<unknown> {
    const headers = new Headers(options.headers);
    headers.set(
      'authorization',
      `Basic ${Buffer.from(`${this.keyId}:${this.keySecret}`).toString('base64')}`,
    );
    const response = await this.transport(`https://api.razorpay.com/v1${path}`, {
      ...options,
      headers,
      signal: AbortSignal.timeout(5000),
    });
    // Provider bodies may contain sensitive operational details; do not expose them.
    if (!response.ok) throw new Error(`Payment provider returned HTTP ${response.status}`);
    return response.json();
  }
}
