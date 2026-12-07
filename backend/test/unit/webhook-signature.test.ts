import { createHmac } from 'node:crypto';
import { verifyWebhookSignature } from '../../src/modules/payments/webhook-signature';

describe('webhook signature verification', () => {
  const secret = 'a-test-secret';
  const body = Buffer.from('{ "event": "payment.captured" }');
  const signature = createHmac('sha256', secret).update(body).digest('hex');

  it('accepts a signature for the exact raw payload', () => {
    expect(verifyWebhookSignature(body, signature, secret)).toBe(true);
  });
  it('rejects modified bytes, invalid hex, and the wrong secret', () => {
    expect(
      verifyWebhookSignature(Buffer.from('{"event":"payment.captured"}'), signature, secret),
    ).toBe(false);
    expect(verifyWebhookSignature(body, 'x'.repeat(64), secret)).toBe(false);
    expect(verifyWebhookSignature(body, signature, 'wrong')).toBe(false);
    expect(verifyWebhookSignature(body, '', secret)).toBe(false);
  });
});
