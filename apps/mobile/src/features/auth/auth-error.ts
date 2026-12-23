import { logger } from '../../lib/logger';
import { mapAuthError, type AuthErrorKind } from './auth-utils';

export class AuthServiceError extends Error {
  readonly kind: AuthErrorKind;
  constructor(kind: AuthErrorKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

export function toAuthError(raw: unknown): AuthServiceError {
  if (raw instanceof AuthServiceError) return raw;
  const mapped = mapAuthError(raw);
  // Log kind only — never emails, tokens, or raw server messages with PII.
  logger.warn('auth_error', { kind: mapped.kind });
  return new AuthServiceError(mapped.kind, mapped.message);
}
