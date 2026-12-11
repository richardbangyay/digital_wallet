import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import type { RedisClient } from '../lib/redis';

export interface SessionClaims {
  sub: string; // user id
  sid: string; // session id (Redis key suffix)
  deviceId: string; // client device identifier
}

interface StoredSession {
  userId: string;
  deviceId: string;
  createdAt: string;
}

/**
 * Server-enforced idle expiry (spec §3A). The JWT only proves who you are; whether the session is still alive
 * is decided by the Redis key `session:<sid>`, whose TTL slides on every authenticated request.
 */
export class SessionService {
  constructor(
    private readonly redis: RedisClient,
    private readonly jwtSecret: string,
    private readonly idleTimeoutSeconds: number,
    private readonly maxAgeSeconds: number,
    private readonly prefix = 'session',
  ) {}

  private key(sid: string) {
    return `${this.prefix}:${sid}`;
  }
  private userIndexKey(userId: string) {
    return `${this.prefix}_by_user:${userId}`;
  }

  async create(userId: string, deviceId: string): Promise<{ accessToken: string; sessionId: string; idleTimeoutSeconds: number }> {
    const sid = crypto.randomBytes(24).toString('base64url');
    const value: StoredSession = { userId, deviceId, createdAt: new Date().toISOString() };
    await this.redis
      .multi()
      .set(this.key(sid), JSON.stringify(value), 'EX', this.idleTimeoutSeconds)
      .sadd(this.userIndexKey(userId), sid)
      .expire(this.userIndexKey(userId), this.maxAgeSeconds)
      .exec();
    const accessToken = jwt.sign({ sid, deviceId } satisfies Omit<SessionClaims, 'sub'>, this.jwtSecret, {
      subject: userId,
      expiresIn: this.maxAgeSeconds,
      algorithm: 'HS256',
    });
    return { accessToken, sessionId: sid, idleTimeoutSeconds: this.idleTimeoutSeconds };
  }

  verifyToken(token: string): SessionClaims {
    return jwt.verify(token, this.jwtSecret, { algorithms: ['HS256'] }) as SessionClaims;
  }

  /** Returns false if the session idled out or was revoked; otherwise slides the TTL forward. */
  async touch(sid: string): Promise<boolean> {
    // EXPIRE returns 0 when the key does not exist, so this is a single round-trip check-and-slide.
    const res = await this.redis.expire(this.key(sid), this.idleTimeoutSeconds);
    return res === 1;
  }

  async destroy(sid: string, userId?: string): Promise<void> {
    await this.redis.del(this.key(sid));
    if (userId) await this.redis.srem(this.userIndexKey(userId), sid);
  }

  /** Kills every live session for a user (used when an admin freezes an account). */
  async destroyAllForUser(userId: string): Promise<number> {
    const sids = await this.redis.smembers(this.userIndexKey(userId));
    if (sids.length) await this.redis.del(...sids.map((s) => this.key(s)));
    await this.redis.del(this.userIndexKey(userId));
    return sids.length;
  }
}
