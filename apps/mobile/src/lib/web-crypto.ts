import * as Crypto from 'expo-crypto';

/**
 * React Native has no WebCrypto. Without it the sign-in library falls back, with
 * only a warning, to a predictable PKCE secret (`Math.random`) sent as it is
 * ("plain"). This fills in the two calls it uses, from the phone's own secure
 * random numbers and SHA-256. Anything that already exists is left alone.
 */
export function ensureWebCrypto(): void {
  const g = globalThis as { crypto?: Partial<Crypto_> };
  g.crypto ??= {};
  if (typeof g.crypto.getRandomValues !== 'function') {
    g.crypto.getRandomValues = ((array: Uint8Array) => Crypto.getRandomValues(array)) as Crypto_['getRandomValues'];
  }
  if (typeof g.crypto.subtle?.digest !== 'function') {
    Object.defineProperty(g.crypto, 'subtle', {
      configurable: true,
      value: {
        digest: (algorithm: string, data: Uint8Array<ArrayBuffer>) => {
          if (algorithm !== 'SHA-256') return Promise.reject(new Error('Only SHA-256 is available'));
          return Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, data);
        },
      },
    });
  }
}
type Crypto_ = typeof globalThis.crypto;

/** Whether the library will really use SHA-256: the same things it looks for. */
export const hasSecurePkce = (): boolean =>
  typeof globalThis.crypto?.getRandomValues === 'function' &&
  typeof globalThis.crypto.subtle?.digest === 'function' &&
  typeof TextEncoder !== 'undefined';
