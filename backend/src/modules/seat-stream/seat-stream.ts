import type { Redis } from 'ioredis';

export const seatChannel = (eventId: string) => `seats:{${eventId}}`;
export const seatVersionKey = (eventId: string) => `seatver:{${eventId}}`;

const publishScript = `
  local version = redis.call('INCR', KEYS[1])
  redis.call('PUBLISH', KEYS[2], tostring(version))
  return version
`;

/** Announce after a database commit; the stream asks clients to refetch. */
export async function publishSeatChange(redis: Redis, eventId: string): Promise<void> {
  await redis.eval(publishScript, 2, seatVersionKey(eventId), seatChannel(eventId));
}
