import jwt from 'jsonwebtoken';
import type { Redis } from 'ioredis';
import { AppError } from '../../http/errors';

const issuer = 'kursi-waiting-room';
const keys = (eventId: string) => [
  `wr:{${eventId}}:queue`,
  `wr:{${eventId}}:seen`,
  `wr:{${eventId}}:active`,
  `wr:{${eventId}}:seq`,
];

const joinScript = `
  local t = redis.call('TIME'); local now = t[1]*1000 + math.floor(t[2]/1000)
  redis.call('ZREMRANGEBYSCORE', KEYS[3], '-inf', now)
  if redis.call('ZSCORE', KEYS[3], ARGV[1]) then return 0 end
  if not redis.call('ZSCORE', KEYS[1], ARGV[1]) then
    redis.call('ZADD', KEYS[1], redis.call('INCR', KEYS[4]), ARGV[1])
  end
  redis.call('ZADD', KEYS[2], now, ARGV[1])
  for _, key in ipairs(KEYS) do redis.call('EXPIRE', key, 86400) end
  return redis.call('ZRANK', KEYS[1], ARGV[1]) + 1
`;
const statusScript = `
  local t = redis.call('TIME'); local now = t[1]*1000 + math.floor(t[2]/1000)
  redis.call('ZREMRANGEBYSCORE', KEYS[3], '-inf', now)
  local expiry = redis.call('ZSCORE', KEYS[3], ARGV[1])
  if expiry then return {0, tonumber(expiry)-now} end
  local rank = redis.call('ZRANK', KEYS[1], ARGV[1])
  if not rank then return {-1, 0} end
  redis.call('ZADD', KEYS[2], now, ARGV[1]); redis.call('EXPIRE', KEYS[2], 86400)
  return {rank+1, 0}
`;
const admitScript = `
  local t = redis.call('TIME'); local now = t[1]*1000 + math.floor(t[2]/1000)
  redis.call('ZREMRANGEBYSCORE', KEYS[3], '-inf', now)
  local admitted = 0
  local scanned = 0
  while scanned < 500 and admitted < tonumber(ARGV[1]) and redis.call('ZCARD', KEYS[3]) < tonumber(ARGV[2]) do
    local first = redis.call('ZRANGE', KEYS[1], 0, 0)[1]
    if not first then break end
    scanned = scanned + 1
    local seen = redis.call('ZSCORE', KEYS[2], first)
    redis.call('ZREM', KEYS[1], first); redis.call('ZREM', KEYS[2], first)
    if seen and tonumber(seen) > now - 30000 then
      redis.call('ZADD', KEYS[3], now + 600000, first); admitted = admitted + 1
    end
  end
  redis.call('EXPIRE', KEYS[3], 86400)
  return admitted
`;
const verifyActiveScript = `
  local t = redis.call('TIME'); local now = t[1]*1000 + math.floor(t[2]/1000)
  local expiry = redis.call('ZSCORE', KEYS[1], ARGV[1])
  if expiry and tonumber(expiry) > now then return 1 else return 0 end
`;

async function redisCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch {
    throw new AppError(
      503,
      'WAITING_ROOM_UNAVAILABLE',
      'Waiting room temporarily unavailable',
      undefined,
      true,
    );
  }
}

export async function joinWaitingRoom(
  redis: Redis,
  eventId: string,
  userId: string,
): Promise<number> {
  const result = await redisCall(() => redis.eval(joinScript, 4, ...keys(eventId), userId));
  if (typeof result !== 'number') throw new Error('Invalid waiting-room response');
  return result;
}

export async function waitingRoomStatus(
  redis: Redis,
  secret: string,
  eventId: string,
  userId: string,
): Promise<{ position: number; admissionToken?: string }> {
  const result: unknown = await redisCall(() =>
    redis.eval(statusScript, 4, ...keys(eventId), userId),
  );
  if (!Array.isArray(result) || typeof result[0] !== 'number' || typeof result[1] !== 'number')
    throw new Error('Invalid waiting-room response');
  if (result[0] < 0) throw new AppError(404, 'NOT_IN_WAITING_ROOM', 'Join the waiting room first');
  if (result[0] > 0) return { position: result[0] };
  const expiresIn = Math.max(1, Math.floor(result[1] / 1000));
  return {
    position: 0,
    admissionToken: jwt.sign({}, secret, {
      algorithm: 'HS256',
      issuer,
      subject: userId,
      audience: eventId,
      expiresIn,
    }),
  };
}

export async function admitWaitingRoom(
  redis: Redis,
  eventId: string,
  perSecond: number,
  maxActive: number,
): Promise<number> {
  const result = await redisCall(() =>
    redis.eval(admitScript, 4, ...keys(eventId), String(perSecond), String(maxActive)),
  );
  if (typeof result !== 'number') throw new Error('Invalid waiting-room response');
  return result;
}

export async function requireAdmission(
  redis: Redis,
  secret: string,
  eventId: string,
  userId: string,
  token: string | undefined,
): Promise<void> {
  try {
    if (!token) throw new Error('missing');
    const payload = jwt.verify(token, secret, { algorithms: ['HS256'], issuer, audience: eventId });
    if (typeof payload === 'string' || payload.sub !== userId) throw new Error('wrong user');
  } catch {
    throw new AppError(
      403,
      'ADMISSION_REQUIRED',
      'A valid waiting-room admission is required',
      undefined,
      true,
    );
  }
  const active = await redisCall(() =>
    redis.eval(verifyActiveScript, 1, keys(eventId)[2]!, userId),
  );
  if (active !== 1)
    throw new AppError(
      403,
      'ADMISSION_REQUIRED',
      'Waiting-room admission has expired',
      undefined,
      true,
    );
}
