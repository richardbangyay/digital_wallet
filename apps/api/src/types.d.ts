import type { AdminRole } from './services/adminAuthService';

declare global {
  namespace Express {
    interface Request {
      user?: { id: string; sessionId: string; deviceId: string };
      admin?: { id: string; sessionId: string; role: AdminRole };
      rawBody?: Buffer;
    }
  }
}

export {};
