import { CanActivate, ExecutionContext, Injectable, createParamDecorator } from '@nestjs/common';
import type { Request } from 'express';
import { JwtService, AccessTokenPayload } from './jwt.service';
import { unauthorized } from '../common/errors';

export interface RequestUser {
  id: string;
  role: string;
}

type AuthedRequest = Request & { user?: RequestUser };

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService) {}

  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) {
      throw unauthorized('Sign in to continue.');
    }
    const payload: AccessTokenPayload = this.jwt.verifyAccess(header.slice('Bearer '.length));
    req.user = { id: payload.sub, role: payload.role };
    return true;
  }
}

export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): RequestUser => {
  const req = ctx.switchToHttp().getRequest<AuthedRequest>();
  if (!req.user) throw unauthorized('Sign in to continue.');
  return req.user;
});
