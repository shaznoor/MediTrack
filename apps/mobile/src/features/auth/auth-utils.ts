/**
 * Pure auth helpers (no Supabase/RN imports — unit-testable in Node).
 * Covers: protected-navigation decisions, user-safe error mapping,
 * reading the links that come back from emails and sign-in pages. See scripts/tests/verify-auth-utils.mjs.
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
 * Screens of the app itself, for someone who is signed in and set up. The one
 * list for the gate below and for opening a tapped reminder.
 */
export const isAppScreen = (segmentPath: string): boolean =>
  segmentPath === 'settings' || /^(\(tabs\)|(medication|conflict|dose|profile)\/)/.test(segmentPath);

/**
 * Decides where the root gate should redirect, or null for "stay".
 * Protected-navigation rules (Phase 2):
 *  - loading/unconfigured-profile: stay (splash/spinner handles it)
 *  - unauthenticated/unconfigured backend: only welcome + (auth) + splash(index)
 *  - password recovery session: forced to reset-password
 *  - authenticated but email unconfirmed: forced to verify-email
 *  - authenticated, onboarding incomplete: forced to onboarding
 *  - authenticated + onboarded: app screens stay; anything else goes to the tabs
 */
export function resolveAuthRoute(ctx: AuthRouteContext): string | null {
  const seg = ctx.segmentPath;
  const inAuthGroup = seg.startsWith('(auth)');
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
  return isAppScreen(seg) ? null : AUTH_PATHS.tabs;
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
  /** An emailed or sign-in link that can't be used. */
  | 'link'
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

export type AuthPath = (typeof AUTH_REDIRECT_PATHS)[keyof typeof AUTH_REDIRECT_PATHS];

export type AuthCallback =
  /** Not for signing in: an ordinary link. */
  | { is: 'other' }
  | { is: 'refused'; reason: 'raw_tokens' | 'unknown_path' | 'incomplete' }
  /** The server says it didn't work. `code` is its error code. */
  | { is: 'failed'; path: AuthPath; code: string }
  | { is: 'code'; path: AuthPath; code: string };

/** Never accepted, wherever in a link they are: anyone can put their own there. */
const TOKENS = ['access_token', 'refresh_token', 'id_token', 'provider_token', 'provider_refresh_token'];
const CODE_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * Reads a link that may complete a sign-in. `uriOf` gives the exact address
 * this app asked the server to return to for a path; nothing else is accepted.
 */
export function readAuthCallback(url: string, uriOf: (path: AuthPath) => string): AuthCallback {
  const [beforeHash = '', ...hash] = url.split('#');
  const [address = '', ...query] = beforeHash.split('?');
  const params = [query.join('?'), hash.join('#')].flatMap((part) => [...new URLSearchParams(part)]);
  const all = (name: string) => params.filter(([k]) => k === name).map(([, v]) => v);

  if (params.some(([k]) => TOKENS.includes(k.toLowerCase()))) return { is: 'refused', reason: 'raw_tokens' };
  const plain = (a: string) => a.replace(/\/$/, '');
  const path = Object.values(AUTH_REDIRECT_PATHS).find((p) => plain(uriOf(p)) === plain(address));
  const codes = all('code');
  if (!path) return codes.length > 0 ? { is: 'refused', reason: 'unknown_path' } : { is: 'other' };

  const error = all('error_code')[0] ?? all('error')[0];
  if (error !== undefined) return { is: 'failed', path, code: error };
  if (codes.length !== 1 || !CODE_PATTERN.test(codes[0]!)) return { is: 'refused', reason: 'incomplete' };
  return { is: 'code', path, code: codes[0]! };
}

/** What a server error in a link means. Its own text is never shown: anyone can write it. */
export function callbackErrorKind(code: string): 'conflict' | 'cancelled' | 'link' {
  if (/^(identity_already_exists|email_exists|user_already_exists)$/.test(code)) return 'conflict';
  return code === 'access_denied' ? 'cancelled' : 'link';
}

export function isEmailUnconfirmed(user: {
  email?: string | null;
  email_confirmed_at?: string | null;
  is_anonymous?: boolean;
}): boolean {
  return Boolean(user.email) && !user.email_confirmed_at && !user.is_anonymous;
}
