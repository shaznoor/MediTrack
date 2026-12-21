/**
 * Pure auth helpers (no Supabase/RN imports — unit-testable in Node).
 * Covers: protected-navigation decisions, user-safe error mapping,
 * OAuth/recovery redirect parsing. See scripts/tests/verify-auth-utils.mjs.
 */

export type AuthStatus = 'loading' | 'unconfigured' | 'unauthenticated' | 'authenticated';

export const AUTH_PATHS = {
  welcome: '/welcome',
  verifyEmail: '/(auth)/verify-email',
  resetPassword: '/(auth)/reset-password',
  onboarding: '/onboarding',
  tabs: '/(tabs)',
} as const;

/** Redirect paths (no route groups) used for Supabase email/OAuth redirects. */
export const AUTH_REDIRECT_PATHS = {
  verifyEmail: 'verify-email',
  resetPassword: 'reset-password',
  callback: 'auth-callback',
} as const;

export interface AuthRouteContext {
  status: AuthStatus;
  isAnonymous: boolean;
  /** email_confirmed_at present (or anonymous/OAuth user with no pending email). */
  emailConfirmed: boolean;
  profileLoaded: boolean;
  onboardingCompleted: boolean;
  passwordRecovery: boolean;
  /** Expo Router segments joined with '/', e.g. "(tabs)/history", "(auth)/login", "". */
  segmentPath: string;
}

/**
 * Builds `AuthRouteContext.segmentPath` from Expo Router `useSegments()`.
 * Must be segments, not `usePathname()`: pathname drops route groups
 * (`(auth)/login` → `/login`), which would break every group check below.
 */
export function segmentsToPath(segments: readonly string[]): string {
  return segments.join('/');
}

/**
 * Decides where the root gate should redirect, or null for "stay".
 * Protected-navigation rules (Phase 2):
 *  - loading/unconfigured-profile: stay (splash/spinner handles it)
 *  - unauthenticated/unconfigured backend: only welcome + (auth) + splash(index)
 *  - password recovery session: forced to reset-password
 *  - authenticated but email unconfirmed: forced to verify-email
 *  - authenticated, onboarding incomplete: forced to onboarding
 *  - authenticated + onboarded: tabs, settings, medication/*, conflict/* and dose/* stay; anything else goes to the tabs
 */
export function resolveAuthRoute(ctx: AuthRouteContext): string | null {
  const seg = ctx.segmentPath;
  const inAuthGroup = seg.startsWith('(auth)');
  const inTabs = seg.startsWith('(tabs)');
  const isSplash = seg === '' || seg === 'index';

  if (ctx.status === 'loading') return null;

  if (ctx.status === 'unconfigured' || ctx.status === 'unauthenticated') {
    if (seg === 'welcome' || inAuthGroup) return null;
    void isSplash; // splash (index) is not a resting place once auth resolves
    return AUTH_PATHS.welcome;
  }

  // authenticated from here
  if (ctx.passwordRecovery) {
    return seg.includes('reset-password') ? null : AUTH_PATHS.resetPassword;
  }
  if (!ctx.isAnonymous && !ctx.emailConfirmed) {
    return seg.includes('verify-email') ? null : AUTH_PATHS.verifyEmail;
  }
  if (!ctx.profileLoaded) return null;
  if (!ctx.onboardingCompleted) {
    return seg === 'onboarding' ? null : AUTH_PATHS.onboarding;
  }
  if (
    inTabs ||
    seg === 'settings' ||
    seg === 'profile/name' ||
    seg === 'profile/timezone' ||
    seg.startsWith('medication/') ||
    seg.startsWith('conflict/') ||
    seg.startsWith('dose/')
  ) {
    return null;
  }
  return AUTH_PATHS.tabs;
}

export type AuthErrorKind =
  /** The identity belongs to another account. */
  | 'conflict'
  /** The profile was changed elsewhere since it was read. */
  | 'stale'
  | 'invalid-credentials'
  | 'email-not-confirmed'
  | 'weak-password'
  | 'rate-limited'
  | 'network'
  | 'not-configured'
  | 'cancelled'
  | 'unknown';

export interface MappedAuthError {
  kind: AuthErrorKind;
  /** User-safe copy. Never echoes raw server messages (may contain emails). */
  message: string;
}

export function mapAuthError(raw: unknown): MappedAuthError {
  const message =
    raw && typeof raw === 'object' && 'message' in raw
      ? String((raw as { message?: unknown }).message ?? '')
      : String(raw ?? '');
  const lower = message.toLowerCase();

  if (lower.includes('fetch') || lower.includes('network')) {
    return { kind: 'network', message: 'Network problem. Check your connection and try again.' };
  }
  if (lower.includes('already') || lower.includes('exists') || lower.includes('registered')) {
    return {
      kind: 'conflict',
      message: 'This identity already belongs to another account. Sign in to that account instead.',
    };
  }
  if (lower.includes('invalid login credentials') || lower.includes('invalid credentials')) {
    return {
      kind: 'invalid-credentials',
      message: 'Incorrect email or password. Please try again.',
    };
  }
  if (lower.includes('email not confirmed')) {
    return {
      kind: 'email-not-confirmed',
      message: 'Please verify your email first — open the link we sent you.',
    };
  }
  if (
    lower.includes('password') &&
    (lower.includes('short') || lower.includes('least') || lower.includes('weak'))
  ) {
    return {
      kind: 'weak-password',
      message:
        'That password is too weak. Use 12+ characters, with a capital and a small letter, a number and a symbol.',
    };
  }
  if (lower.includes('rate limit') || lower.includes('too many')) {
    return {
      kind: 'rate-limited',
      message: 'Too many attempts. Please wait a moment and try again.',
    };
  }
  return { kind: 'unknown', message: 'Something went wrong. Please try again.' };
}

export interface OAuthCallbackParams {
  code: string | null;
  accessToken: string | null;
  refreshToken: string | null;
  type: string | null;
  error: string | null;
  errorDescription: string | null;
}

/** Parses Supabase redirect URLs (PKCE `code` in query, or implicit tokens in fragment). */
export function parseOAuthCallback(url: string): OAuthCallbackParams {
  const out: OAuthCallbackParams = {
    code: null,
    accessToken: null,
    refreshToken: null,
    type: null,
    error: null,
    errorDescription: null,
  };
  try {
    const hashIndex = url.indexOf('#');
    const queryIndex = url.indexOf('?');
    const query =
      queryIndex >= 0 ? url.slice(queryIndex + 1, hashIndex >= 0 ? hashIndex : url.length) : '';
    const fragment = hashIndex >= 0 ? url.slice(hashIndex + 1) : '';
    const params = new URLSearchParams(`${query}&${fragment}`);
    out.code = params.get('code');
    out.accessToken = params.get('access_token');
    out.refreshToken = params.get('refresh_token');
    out.type = params.get('type');
    out.error = params.get('error');
    out.errorDescription = params.get('error_description');
  } catch {
    // malformed URL -> all null
  }
  return out;
}

/**
 * True for a password-recovery redirect delivered with implicit-flow tokens
 * (`#access_token=…&type=recovery`). `setSession` emits SIGNED_IN, not
 * PASSWORD_RECOVERY, so the caller must flag recovery itself.
 */
export function isRecoveryCallback(url: string): boolean {
  const p = parseOAuthCallback(url);
  return p.type === 'recovery' && !p.error;
}

export function isEmailUnconfirmed(user: {
  email?: string | null;
  email_confirmed_at?: string | null;
  is_anonymous?: boolean;
}): boolean {
  return Boolean(user.email) && !user.email_confirmed_at && !user.is_anonymous;
}
