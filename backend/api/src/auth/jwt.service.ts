import { Injectable } from '@nestjs/common';
import jwt from 'jsonwebtoken';
import { unauthorized } from '../common/errors';

export interface AccessTokenPayload {
  sub: string;
  role: string;
}

@Injectable()
export class JwtService {
  private get secret(): string {
    return process.env.JWT_SECRET ?? 'dev-secret-change-me';
  }

  signAccess(payload: AccessTokenPayload): string {
    return jwt.sign(payload, this.secret, { expiresIn: '15m' });
  }

  verifyAccess(token: string): AccessTokenPayload {
    try {
      const decoded = jwt.verify(token, this.secret) as unknown as AccessTokenPayload;
      if (!decoded.sub || !decoded.role) throw new Error('bad payload');
      return { sub: decoded.sub, role: decoded.role };
    } catch {
      throw unauthorized('Your session has ended. Sign in again.');
    }
  }
}
