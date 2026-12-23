import type { Session, User } from '@supabase/supabase-js';
import * as AppleAuthentication from 'expo-apple-authentication';
import * as Crypto from 'expo-crypto';
import * as WebBrowser from 'expo-web-browser';

import { getSupabaseClient } from '../../lib/supabase';
import { readSavedSession } from '../../lib/session-storage';
import { completeAuthCallback, forgetFlows, makeRedirectUri, rememberFlow, requireSecurePkce } from './auth-callback';
import { AuthServiceError, toAuthError } from './auth-error';
import { AUTH_REDIRECT_PATHS } from './auth-utils';

export { AuthServiceError } from './auth-error';

WebBrowser.maybeCompleteAuthSession();

function requireClient() {
  const client = getSupabaseClient();
  if (!client) {
    throw new AuthServiceError('not-configured', 'Backend is not configured for this build.');
  }
  return client;
}

async function openOAuth(provider: 'google' | 'apple', mode: 'sign-in' | 'link' | 'confirm'): Promise<Session | null> {
  const client = requireClient();
  requireSecurePkce();
  const redirectTo = makeRedirectUri(AUTH_REDIRECT_PATHS.callback);
  const options = { redirectTo, skipBrowserRedirect: true as const };
  const { data, error } =
    mode === 'link'
      ? await client.auth.linkIdentity({ provider, options })
      : await client.auth.signInWithOAuth({ provider, options });
  if (error) throw toAuthError(error);
  const url = data?.url;
  if (!url) throw new AuthServiceError('unknown', 'Could not start sign-in. Please try again.');

  const { data: now } = await client.auth.getSession();
  await rememberFlow(AUTH_REDIRECT_PATHS.callback, mode === 'sign-in' ? null : (now.session?.user.id ?? null));

  const result = await WebBrowser.openAuthSessionAsync(url, redirectTo);
  if (result.type !== 'success') {
    throw new AuthServiceError('cancelled', 'Sign-in was cancelled.');
  }
  return completeAuthCallback(result.url);
}

async function signInWithAppleNative(): Promise<{ token: string; nonce: string }> {
  const rawNonce = Crypto.randomUUID();
  const hashedNonce = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, rawNonce);
  const credential = await AppleAuthentication.signInAsync({
    requestedScopes: [
      AppleAuthentication.AppleAuthenticationScope.FULL_NAME,
      AppleAuthentication.AppleAuthenticationScope.EMAIL,
    ],
    nonce: hashedNonce,
  });
  if (!credential.identityToken) {
    throw new AuthServiceError('unknown', 'Apple sign-in did not return a token. Please try again.');
  }
  // Apple receives the SHA-256 hash; Supabase must get the RAW nonce (it
  // hashes it and compares against the token's `nonce` claim).
  return { token: credential.identityToken, nonce: rawNonce };
}

export async function appleNativeAvailable(): Promise<boolean> {
  try {
    return await AppleAuthentication.isAvailableAsync();
  } catch {
    return false;
  }
}

/** True while the user's own sign-out runs. Any other sign-out came from the server. */
let signingOut = false;
export const isUserSigningOut = () => signingOut;

export const authService = {
  async signUpEmail(input: {
    email: string;
    password: string;
    displayName?: string;
    homeTimezone: string;
    timezoneMode: 'home' | 'device';
  }): Promise<{ user: User | null; needsVerification: boolean }> {
    const client = requireClient();
    try {
      requireSecurePkce();
      const { data, error } = await client.auth.signUp({
        email: input.email,
        password: input.password,
        options: {
          emailRedirectTo: makeRedirectUri(AUTH_REDIRECT_PATHS.verifyEmail),
          data: {
            display_name: input.displayName ?? null,
            home_timezone: input.homeTimezone,
            timezone_mode: input.timezoneMode,
          },
        },
      });
      if (error) throw error;
      if (!data.session) await rememberFlow(AUTH_REDIRECT_PATHS.verifyEmail);
      return { user: data.user, needsVerification: !data.session };
    } catch (e) {
      throw toAuthError(e);
    }
  },

  async signInEmail(email: string, password: string): Promise<Session> {
    const client = requireClient();
    try {
      const { data, error } = await client.auth.signInWithPassword({ email, password });
      if (error) throw error;
      if (!data.session) throw new Error('no session');
      return data.session;
    } catch (e) {
      throw toAuthError(e);
    }
  },

  async signInGuest(homeTimezone: string): Promise<Session> {
    const client = requireClient();
    try {
      const { data, error } = await client.auth.signInAnonymously({
        options: { data: { home_timezone: homeTimezone, timezone_mode: 'home' } },
      });
      if (error) throw error;
      if (!data.session) throw new Error('no session');
      return data.session;
    } catch (e) {
      throw toAuthError(e);
    }
  },

  async signInGoogle(): Promise<Session | null> {
    try {
      return await openOAuth('google', 'sign-in');
    } catch (e) {
      throw toAuthError(e);
    }
  },

  async signInApple(): Promise<Session | null> {
    const client = requireClient();
    try {
      if (await appleNativeAvailable()) {
        const { token, nonce } = await signInWithAppleNative();
        const { data, error } = await client.auth.signInWithIdToken({
          provider: 'apple',
          token,
          nonce,
        });
        if (error) throw error;
        return data.session;
      }
      return await openOAuth('apple', 'sign-in');
    } catch (e) {
      throw toAuthError(e);
    }
  },

  /**
   * Link email+password to the CURRENT (anonymous) user — same UID is kept
   * (SECURITY.md §4). Requires email confirmation when enabled on the
   * project; the user stays anonymous until the email is confirmed.
   */
  async linkEmail(email: string, password: string, displayName?: string): Promise<void> {
    const client = requireClient();
    try {
      requireSecurePkce();
      const { data, error } = await client.auth.updateUser(
        {
          email,
          password,
          data: { display_name: displayName ?? undefined },
        },
        { emailRedirectTo: makeRedirectUri(AUTH_REDIRECT_PATHS.verifyEmail) },
      );
      if (error) throw error;
      if (!data.user) throw new Error('no user');
      await rememberFlow(AUTH_REDIRECT_PATHS.verifyEmail, data.user.id);
    } catch (e) {
      throw toAuthError(e);
    }
  },

  async linkGoogle(): Promise<Session | null> {
    try {
      return await openOAuth('google', 'link');
    } catch (e) {
      throw toAuthError(e);
    }
  },

  /** Signs in once more to the account in use, and to no other. */
  async confirmGoogle(userId: string): Promise<Session | null> {
    try {
      const { data } = await requireClient().auth.getSession();
      // Without it, the answer couldn't be held to this account.
      if (data.session?.user.id !== userId) {
        throw new AuthServiceError('network', 'Network problem. Check your connection and try again.');
      }
      return await openOAuth('google', 'confirm');
    } catch (e) {
      throw toAuthError(e);
    }
  },

  async linkApple(): Promise<Session | null> {
    const client = requireClient();
    try {
      if (await appleNativeAvailable()) {
        const { token, nonce } = await signInWithAppleNative();
        const { data, error } = await client.auth.linkIdentity({
          provider: 'apple',
          token,
          nonce,
        });
        if (error) throw error;
        return data.session;
      }
      return await openOAuth('apple', 'link');
    } catch (e) {
      throw toAuthError(e);
    }
  },

  async sendPasswordReset(email: string): Promise<void> {
    const client = requireClient();
    try {
      requireSecurePkce();
      const { error } = await client.auth.resetPasswordForEmail(email, {
        redirectTo: makeRedirectUri(AUTH_REDIRECT_PATHS.resetPassword),
      });
      if (error) throw error;
      await rememberFlow(AUTH_REDIRECT_PATHS.resetPassword);
    } catch (e) {
      throw toAuthError(e);
    }
  },

  async updatePassword(newPassword: string): Promise<void> {
    const client = requireClient();
    try {
      const { error } = await client.auth.updateUser({ password: newPassword });
      if (error) throw error;
    } catch (e) {
      throw toAuthError(e);
    }
  },

  async verifyEmailOtp(email: string, token: string): Promise<Session> {
    const client = requireClient();
    try {
      const { data, error } = await client.auth.verifyOtp({
        email,
        token,
        type: 'email',
      });
      if (error) throw error;
      if (!data.session) throw new Error('no session');
      return data.session;
    } catch (e) {
      throw toAuthError(e);
    }
  },

  async resendVerification(email: string): Promise<void> {
    const client = requireClient();
    try {
      requireSecurePkce();
      const { error } = await client.auth.resend({
        type: 'signup',
        email,
        options: { emailRedirectTo: makeRedirectUri(AUTH_REDIRECT_PATHS.verifyEmail) },
      });
      if (error) throw error;
      await rememberFlow(AUTH_REDIRECT_PATHS.verifyEmail);
    } catch (e) {
      throw toAuthError(e);
    }
  },

  async refreshEmailConfirmation(email: string): Promise<User | null> {
    const client = requireClient();
    const { data } = await client.auth.getUser();
    void email;
    return data.user;
  },

  /** Makes a checked arrival the phone's session. Only the auth store calls this, after deciding. */
  async adopt(session: Session): Promise<Session> {
    const { data, error } = await requireClient().auth.setSession(session);
    if (error || !data.session) throw toAuthError(error ?? new Error('no session'));
    return data.session;
  },

  /**
   * This phone only, and without a connection too: then the server isn't told,
   * and the old session there simply runs out.
   */
  async signOut(): Promise<void> {
    const client = requireClient();
    signingOut = true;
    try {
      const { error } = await client.auth.signOut({ scope: 'local' });
      // What counts is that nothing is left here. The library also reports that it couldn't tell the server.
      if (error && (await readSavedSession())) throw error;
      // Signing out has worked by now, whatever happens to these.
      await forgetFlows().catch(() => undefined);
    } catch (e) {
      throw toAuthError(e);
    } finally {
      signingOut = false;
    }
  },
};
