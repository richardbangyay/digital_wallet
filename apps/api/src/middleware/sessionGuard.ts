import type { NextFunction, Request, Response } from 'express';
import type { SessionService } from '../services/sessionService';

/**
 * Spec §3A: server-enforced 3-minute auto-logoff. A valid JWT is not enough: the Redis session key must
 * still exist, and every authenticated request slides its 180-second TTL forward.
 */
export function requireActiveSession(sessions: SessionService) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'UNAUTHORIZED' });
    }
    let payload;
    try {
      payload = sessions.verifyToken(authHeader.slice(7));
    } catch {
      return res.status(401).json({ error: 'INVALID_TOKEN' });
    }
    const alive = await sessions.touch(payload.sid);
    if (!alive) {
      return res.status(401).json({
        error: 'SESSION_EXPIRED',
        message: 'Logged out due to 3 minutes of inactivity. Please re-authenticate with biometrics.',
      });
    }
    req.user = { id: payload.sub, sessionId: payload.sid, deviceId: payload.deviceId };
    next();
  };
}
