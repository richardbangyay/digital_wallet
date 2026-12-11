import type { RedisClient } from '../lib/redis';
import { tooManyRequests } from '../lib/errors';

/**
 * Fixed-window counter in Redis. Cheap, shared across API instances, and good enough for OTP throttling
 * and login brute-force protection.
 */
export class RateLimiter {
  constructor(private readonly redis: RedisClient) {}

  /** Throws 429 when `key` has been hit more than `limit` times in the current `windowSeconds`. */
  async consume(key: string, limit: number, windowSeconds: number, code = 'RATE_LIMITED'): Promise<void> {
    const redisKey = `rl:${key}`;
    const results = await this.redis.multi().incr(redisKey).expire(redisKey, windowSeconds, 'NX').exec();
    const count = Number(results?.[0]?.[1] ?? 0);
    if (count > limit) {
      const ttl = await this.redis.ttl(redisKey);
      throw tooManyRequests(code, `Too many requests. Try again in ${Math.max(ttl, 1)} seconds.`);
    }
  }
}
