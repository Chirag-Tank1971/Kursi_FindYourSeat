import type { Redis } from 'ioredis';

/**
 * Booking parties: friends choosing seats for the same show together.
 *
 * A party is only presence, never a booking. Each member still holds and pays
 * for their own seats through the normal booking flow, which is what keeps
 * two people from getting the same seat; the party only shows everyone what
 * the others are picking and looking at, live.
 *
 * Storage: one Redis hash per party (member id -> JSON), expiring a few hours
 * after the last update. Every change is published on the party's channel as
 * a full snapshot, so a client never has to merge partial updates.
 */

export const PARTY_TTL_SECONDS = 3 * 60 * 60;
/** A member who has not been heard from in this long has left (closed the tab). */
export const MEMBER_STALE_MS = 35_000;
export const MAX_PICKS = 12;

/** Colours for members, in join order; distinct on the dark hall and the seat map. */
export const PARTY_COLORS = [
  '#5ec8f2',
  '#f27ea9',
  '#9be15d',
  '#c49bff',
  '#ffb35c',
  '#4fe0c0',
] as const;

export interface PartyMember {
  id: string;
  name: string;
  color: string;
  picks: string[];
  looking: string | null;
  /** Last heard from (ms since epoch). */
  at: number;
}

export const partyKey = (eventId: string, partyId: string) => `party:{${eventId}}:${partyId}`;
export const partyChannel = (eventId: string, partyId: string) => `partych:{${eventId}}:${partyId}`;

function parse(value: string): PartyMember | null {
  try {
    const member = JSON.parse(value) as PartyMember;
    return typeof member.id === 'string' && typeof member.at === 'number' ? member : null;
  } catch {
    return null;
  }
}

/** Everyone still present, in the order they joined (by colour slot). */
export async function readParty(
  redis: Redis,
  eventId: string,
  partyId: string,
  now = Date.now(),
): Promise<PartyMember[]> {
  const all = await redis.hgetall(partyKey(eventId, partyId));
  return Object.values(all)
    .map(parse)
    .filter((member): member is PartyMember => !!member && now - member.at < MEMBER_STALE_MS)
    .sort(
      (a, b) => PARTY_COLORS.indexOf(a.color as never) - PARTY_COLORS.indexOf(b.color as never),
    );
}

async function publish(redis: Redis, eventId: string, partyId: string): Promise<PartyMember[]> {
  const members = await readParty(redis, eventId, partyId);
  await redis.publish(partyChannel(eventId, partyId), JSON.stringify(members));
  return members;
}

/**
 * Join, or update what you are picking and looking at. A member keeps their
 * colour; a new member gets the first colour nobody present is using.
 */
export async function updatePresence(
  redis: Redis,
  eventId: string,
  partyId: string,
  user: { id: string; name: string },
  update: { picks: string[]; looking: string | null },
): Promise<PartyMember[]> {
  const key = partyKey(eventId, partyId);
  const present = await readParty(redis, eventId, partyId);
  const existing = present.find((member) => member.id === user.id);
  const taken = new Set(
    present.filter((member) => member.id !== user.id).map((member) => member.color),
  );
  const color =
    existing?.color ??
    PARTY_COLORS.find((c) => !taken.has(c)) ??
    PARTY_COLORS[present.length % PARTY_COLORS.length]!;
  const member: PartyMember = {
    id: user.id,
    name: user.name,
    color,
    picks: [...new Set(update.picks)].slice(0, MAX_PICKS),
    looking: update.looking,
    at: Date.now(),
  };
  await redis
    .multi()
    .hset(key, user.id, JSON.stringify(member))
    .expire(key, PARTY_TTL_SECONDS)
    .exec();
  return publish(redis, eventId, partyId);
}

export async function leaveParty(
  redis: Redis,
  eventId: string,
  partyId: string,
  userId: string,
): Promise<void> {
  await redis.hdel(partyKey(eventId, partyId), userId);
  await publish(redis, eventId, partyId);
}
