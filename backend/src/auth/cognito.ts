import type { RequestHandler } from 'express';
import { HttpError } from '../errors.js';
import type { Store } from '../storage/store.js';

export interface IdTokenVerifier { verify(token: string): Promise<{ sub: string; email?: unknown; name?: unknown }> }

/**
 * AWS identity: a Cognito ID token in `Authorization: Bearer <token>`, verified here (signature, issuer,
 * audience, expiry). D-37: the caller's users row is created from the token on first use and never overwritten.
 */
export function cognitoAuth({ verifier, store }: { verifier: IdTokenVerifier; store: Store }): RequestHandler {
  return async (req, res, next) => {
    const [scheme, token] = (req.get('Authorization') ?? '').split(' ');
    const claims = scheme === 'Bearer' && token ? await verifier.verify(token).catch(() => null) : null;
    if (!claims || typeof claims.email !== 'string' || typeof claims.name !== 'string') {
      throw new HttpError(401, 'UNAUTHENTICATED', 'Sign in again.');
    }
    let user = await store.getUser(claims.sub);
    if (!user) {
      user = { userId: claims.sub, email: claims.email.trim().toLowerCase(), name: claims.name };
      await store.ensureUser(user);
    }
    res.locals.caller = user;
    next();
  };
}
