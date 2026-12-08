import { canSee, can, type Actor, type Scope } from './can';
import type { Permission } from './permissions';

/** P2 §4 rule 1: HTTP 403 — the actor can see the resource but not perform the action. */
export class ForbiddenError extends Error {
  readonly status = 403;
  readonly code = 'FORBIDDEN';
  constructor(message = 'You do not have permission to do this') {
    super(message);
    this.name = 'ForbiddenError';
  }
}

/** P2 §4 rule 3: HTTP 404 — outside the actor's reach, or does not exist (indistinguishable). */
export class NotFoundError extends Error {
  readonly status = 404;
  readonly code = 'NOT_FOUND';
  constructor(message = 'Not found') {
    super(message);
    this.name = 'NotFoundError';
  }
}

/** HTTP 401 — no valid session. */
export class UnauthenticatedError extends Error {
  readonly status = 401;
  readonly code = 'UNAUTHENTICATED';
  constructor(message = 'Sign in required') {
    super(message);
    this.name = 'UnauthenticatedError';
  }
}

/** Throws NotFoundError when the scope is outside the actor's reach, ForbiddenError when visible but not allowed. */
export function requirePermission(actor: Actor, permission: Permission, scope: Scope): void {
  if (!canSee(actor, scope)) throw new NotFoundError();
  if (!can(actor, permission, scope)) throw new ForbiddenError();
}
