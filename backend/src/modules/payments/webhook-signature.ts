import { createHmac, timingSafeEqual } from 'node:crypto';

/** Verify the original request bytes, before parsing or normalizing JSON. */
export function verifyWebhookSignature(body: Buffer, signature: string, secret: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(signature) || secret.length === 0) return false;
  const expected = createHmac('sha256', secret).update(body).digest();
  const supplied = Buffer.from(signature, 'hex');
  return timingSafeEqual(expected, supplied);
}
