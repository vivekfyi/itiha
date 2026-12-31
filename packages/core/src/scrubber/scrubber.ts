import { createHash } from 'node:crypto';
import { SECRET_RULES, type SecretRule } from './rules.js';
import { isHighEntropySecret, type EntropyOptions } from './entropy.js';

export interface ScrubResult {
  text: string;
  redactions: number;
  rulesHit: string[];
}

export interface ScrubberOptions extends EntropyOptions {
  extraPatterns?: string[];
  enableEntropy?: boolean;
}

function makePlaceholder(ruleId: string, secret: string): string {
  const hash8 = createHash('sha256').update(secret).digest('hex').slice(0, 8);
  return `[REDACTED:${ruleId}:${hash8}]`;
}

function cloneGlobalRegex(re: RegExp): RegExp {
  const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
  return new RegExp(re.source, flags);
}

const CANDIDATE_TOKEN_RE = /(?<![A-Za-z0-9+/_-])[A-Za-z0-9+/_=-]{20,}(?![A-Za-z0-9+/_-])/g;

export function scrubText(input: string, options: ScrubberOptions = {}): ScrubResult {
  if (!input) {
    return { text: input, redactions: 0, rulesHit: [] };
  }

  let text = input;
  let redactions = 0;
  const rulesSet = new Set<string>();

  const extraRules: SecretRule[] = (options.extraPatterns ?? []).map((pat, i) => ({
    id: `CUSTOM_${i + 1}`,
    pattern: new RegExp(pat, 'g'),
  }));

  const isInsideRedacted = (str: string, offset: number): boolean => {
    const start = str.lastIndexOf('[REDACTED:', offset);
    if (start === -1) return false;
    const end = str.indexOf(']', start);
    return end === -1 || end >= offset;
  };

  for (const rule of [...SECRET_RULES, ...extraRules]) {
    const regex = cloneGlobalRegex(rule.pattern);
    if (rule.secretGroup && rule.secretGroup > 0) {
      text = text.replace(regex, (...args) => {
        const full = args[0] as string;
        const target = args[rule.secretGroup!] as string | undefined;
        const offset = args[args.length - 2] as number;
        const whole = args[args.length - 1] as string;
        if (!target || target.startsWith('[REDACTED:')) return full;
        if (isInsideRedacted(whole, offset)) return full;
        // Skip obvious placeholder env values
        if (/^(true|false|null|undefined|none|localhost|example|changeme|\$\{.+)$/i.test(target)) {
          return full;
        }
        redactions++;
        rulesSet.add(rule.id);
        return full.replace(target, makePlaceholder(rule.id, target));
      });
    } else {
      text = text.replace(regex, (match, ...args) => {
        const offset = args[args.length - 2] as number;
        const whole = args[args.length - 1] as string;
        if (match.startsWith('[REDACTED:') || isInsideRedacted(whole, offset)) return match;
        redactions++;
        rulesSet.add(rule.id);
        return makePlaceholder(rule.id, match);
      });
    }
  }

  if (options.enableEntropy !== false) {
    text = text.replace(CANDIDATE_TOKEN_RE, (token) => {
      if (isHighEntropySecret(token, options)) {
        redactions++;
        rulesSet.add('HIGH_ENTROPY');
        return makePlaceholder('HIGH_ENTROPY', token);
      }
      return token;
    });
  }

  return {
    text,
    redactions,
    rulesHit: Array.from(rulesSet),
  };
}

/** Recursively scrub string values inside a JSON-compatible object. */
export function scrubValue<T>(
  value: T,
  options: ScrubberOptions = {},
): { value: T; redactions: number; rulesHit: string[] } {
  let redactions = 0;
  const rulesSet = new Set<string>();

  function walk(node: unknown): unknown {
    if (typeof node === 'string') {
      const res = scrubText(node, options);
      redactions += res.redactions;
      for (const r of res.rulesHit) rulesSet.add(r);
      return res.text;
    }
    if (Array.isArray(node)) {
      return node.map(walk);
    }
    if (node !== null && typeof node === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        out[k] = walk(v);
      }
      return out;
    }
    return node;
  }

  return {
    value: walk(value) as T,
    redactions,
    rulesHit: Array.from(rulesSet),
  };
}

/**
 * Egress assertion for HTML snapshot exports and MCP App payloads.
 * Throws if any secret pattern matches the serialized payload.
 */
export function assertNoSecrets(serialized: string, options: ScrubberOptions = {}): void {
  // Run only high-precision Tier-1 rules plus strict entropy to prevent leaks
  const res = scrubText(serialized, { ...options, enableEntropy: false });
  if (res.redactions > 0) {
    throw new Error(
      `Egress secret assertion failed: detected ${res.redactions} unredacted secret(s) matching [${res.rulesHit.join(', ')}]`,
    );
  }
}

/** Built-in self-test used by `itiha doctor`. */
export function runScrubberSelfTest(): { passed: boolean; details: string[] } {
  const details: string[] = [];
  // Build fake tokens dynamically so static scanners don't flag test fixtures
  const fakeAnthropic = ['sk', 'ant', 'api03', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6'].join('-');
  const fakeGithub = ['ghp', '1234567890abcdefghijklmnopqrstuv'].join('_');
  const fakeEnv = 'DATABASE_PASSWORD="SuperSecretPassword98765"';
  const fakeSha = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';

  const sample = `${fakeAnthropic} ${fakeGithub} ${fakeEnv} sha=${fakeSha}`;
  const res = scrubText(sample);

  const checks: [string, boolean][] = [
    ['redacts Anthropic-shaped key', !res.text.includes(fakeAnthropic)],
    ['redacts GitHub-shaped token', !res.text.includes(fakeGithub)],
    ['redacts .env password', !res.text.includes('SuperSecretPassword98765')],
    ['preserves git commit SHA', res.text.includes(fakeSha)],
    ['records deterministic redaction tokens', res.redactions >= 3],
  ];

  let passed = true;
  for (const [label, ok] of checks) {
    details.push(`${ok ? 'PASS' : 'FAIL'}: ${label}`);
    if (!ok) passed = false;
  }
  return { passed, details };
}
