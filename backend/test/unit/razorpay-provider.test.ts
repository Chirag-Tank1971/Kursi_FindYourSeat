import { RazorpayProvider } from '../../src/modules/payments/razorpay.provider';

describe('Razorpay provider adapter', () => {
  it('sends a stable idempotency key and validates the refund response', async () => {
    const fetcher = jest.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 'refund_1',
          payment_id: 'pay_1',
          amount: 500,
          status: 'pending',
        }),
        { status: 200 },
      ),
    );
    const provider = new RazorpayProvider('test-key', 'test-secret', fetcher as typeof fetch);
    const refund = await provider.refund('pay_1', 500, 'refund-id-12345');
    expect(refund.status).toBe('pending');
    const [url, options] = fetcher.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.razorpay.com/v1/payments/pay_1/refund');
    expect(new Headers(options.headers).get('X-Refund-Idempotency')).toBe('refund-id-12345');
    expect(JSON.parse(options.body as string)).toEqual({ amount: 500 });
  });

  it('rejects responses with a mismatching order amount', async () => {
    const fetcher = jest.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 'order_1',
          amount: 1,
          currency: 'INR',
          receipt: 'receipt',
        }),
        { status: 200 },
      ),
    );
    const provider = new RazorpayProvider('test-key', 'test-secret', fetcher as typeof fetch);
    await expect(provider.createOrder(500, 'INR', 'receipt')).rejects.toThrow(/does not match/);
  });

  it('recovers only the exact receipt after an uncertain order creation', async () => {
    const fetcher = jest.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          items: [
            { id: 'order_1', amount: 500, currency: 'INR', receipt: 'similar' },
            { id: 'order_2', amount: 500, currency: 'INR', receipt: 'receipt' },
          ],
        }),
        { status: 200 },
      ),
    );
    const provider = new RazorpayProvider('test-key', 'test-secret', fetcher as typeof fetch);
    expect((await provider.findOrder('receipt'))?.id).toBe('order_2');
  });
});
