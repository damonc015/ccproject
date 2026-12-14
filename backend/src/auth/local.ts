import type { RequestHandler, Response } from 'express';
import { HttpError } from '../errors.js';
import type { Store, User } from '../storage/store.js';

export type Caller = User;

/** Local development only: trusts the X-Dev-User-Id header. Never in AWS. */
export function localAuth(store: Store): RequestHandler {
  return async (req, res, next) => {
    const id = req.get('X-Dev-User-Id');
    const user = id ? await store.getUser(id) : null;
    if (!user) throw new HttpError(401, 'UNAUTHENTICATED', 'Choose a registered local test user.');
    res.locals.caller = user;
    next();
  };
}

export function caller(res: Response): Caller {
  return res.locals.caller as Caller;
}
