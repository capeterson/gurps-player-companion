import type { MiddlewareHandler } from 'hono';
import { trustedExecutionFor } from '../services/executionContext.ts';
import { AuthError, type AuthenticatedUser, resolveAuthHeader } from './session.ts';

export type AuthVariables = { user: AuthenticatedUser; requestId: string };

function authMiddleware(
  policy: 'user' | 'active-user' | 'active-jwt',
): MiddlewareHandler<{ Variables: AuthVariables }> {
  return async (c, next) => {
    const trusted = trustedExecutionFor(c.req.raw);
    let user: AuthenticatedUser | null;
    if (trusted) {
      // Delegated requests cannot satisfy JWT-only routes, even with a bearer header.
      if (policy === 'active-jwt') return c.json({ error: 'unauthorized' }, 401);
      user = trusted.user;
    } else {
      try {
        user = await resolveAuthHeader(c.req.header('authorization'));
      } catch (err) {
        if (err instanceof AuthError) return c.json({ error: err.code }, 401);
        throw err;
      }
      if (!user || (policy === 'active-jwt' && user.authMethod !== 'jwt')) {
        return c.json({ error: 'unauthorized' }, 401);
      }
    }
    if (policy !== 'user' && user.suspendedAt) return c.json({ error: 'suspended' }, 403);
    c.set('user', user);
    await next();
  };
}

export const requireUser = authMiddleware('user');
export const requireActiveJwt = authMiddleware('active-jwt');
export const requireActiveUser = authMiddleware('active-user');
