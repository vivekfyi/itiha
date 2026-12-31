/** Compute Shannon entropy in bits per character. */
export function shannonEntropy(input: string): number {
  if (input.length === 0) return 0;
  const counts = new Map<string, number>();
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / input.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const GIT_SHA_RE = /^[0-9a-f]{40}$/i;
const SRI_RE = /^sha(?:256|384|512)-[A-Za-z0-9+/=]+$/;
const REDACTED_RE = /^\[REDACTED:[A-Z0-9_]+:[a-f0-9]{8}\]$/;
const HEX_ONLY_RE = /^[0-9a-f]+$/i;
const BASE64_LIKE_RE = /^[A-Za-z0-9+/_-]+=*$/;

export interface EntropyOptions {
  base64Threshold?: number;
  hexThreshold?: number;
  minLength?: number;
}

export function isAllowlistedToken(token: string): boolean {
  if (REDACTED_RE.test(token)) return true;
  if (UUID_RE.test(token)) return true;
  if (ULID_RE.test(token)) return true;
  if (GIT_SHA_RE.test(token)) return true;
  if (SRI_RE.test(token)) return true;
  // Ignore obvious URLs, paths, or camelCase identifiers with no digits
  if (token.includes('://') || token.startsWith('/') || token.startsWith('./')) return true;
  if (!/\d/.test(token)) return true;
  return false;
}

export function isHighEntropySecret(token: string, opts: EntropyOptions = {}): boolean {
  const minLength = opts.minLength ?? 20;
  const base64Threshold = opts.base64Threshold ?? 4.5;
  const hexThreshold = opts.hexThreshold ?? 3.3;

  if (token.length < minLength) return false;
  if (isAllowlistedToken(token)) return false;

  const h = shannonEntropy(token);

  if (HEX_ONLY_RE.test(token)) {
    // 40-char git SHAs already allowlisted above; flag other high-entropy hex >= 32 chars
    return token.length >= 32 && h >= hexThreshold;
  }

  if (BASE64_LIKE_RE.test(token)) {
    // Require mixed character classes to cut false positives on identifiers/timestamps
    const hasLower = /[a-z]/.test(token);
    const hasUpper = /[A-Z]/.test(token);
    const hasDigit = /\d/.test(token);
    if ((hasLower && hasUpper && hasDigit) || (hasDigit && token.length >= 32)) {
      return h >= base64Threshold;
    }
  }

  return false;
}
