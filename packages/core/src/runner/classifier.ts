import type { ErrorClass } from '../schemas/index.js';

const TRANSIENT_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /\b(?:429|rate[ _-]?limit|too many requests)\b/i, reason: 'rate limit' },
  { pattern: /\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)\b/i, reason: 'network error' },
  { pattern: /\b(?:EADDRINUSE|address already in use|port \d+ is already)\b/i, reason: 'port conflict' },
  { pattern: /\b(?:502|503|504)\s+(?:Bad Gateway|Service Unavailable|Gateway Timeout)\b/i, reason: 'upstream 5xx' },
  { pattern: /\bsocket hang up\b/i, reason: 'socket hang up' },
  { pattern: /\boverloaded(?:_error)?\b/i, reason: 'provider overloaded' },
  { pattern: /\bflaky\b/i, reason: 'flaky test marker' },
];

export interface ClassificationResult {
  errorClass: ErrorClass;
  reason: string;
  burnsRetryAttempt: boolean;
  backoffMs: number;
}

/**
 * Separate transient/infra failures (backoff without burning the 3-attempt cap)
 * from deterministic code/logic failures (count toward the 3-attempt retry cap).
 */
export function classifyFailure(
  exitCode: number | null,
  output: string,
  transientRetryCount = 0,
): ClassificationResult {
  if (exitCode === 0) {
    return {
      errorClass: 'none',
      reason: 'passed',
      burnsRetryAttempt: false,
      backoffMs: 0,
    };
  }

  for (const rule of TRANSIENT_PATTERNS) {
    if (rule.pattern.test(output)) {
      const backoffMs = Math.min(30_000, 1000 * 2 ** Math.min(transientRetryCount, 5));
      return {
        errorClass: 'infra_transient',
        reason: `Transient infra failure detected (${rule.reason})`,
        burnsRetryAttempt: false,
        backoffMs,
      };
    }
  }

  return {
    errorClass: 'code_logic',
    reason: `Verification exited with code ${exitCode ?? 'null'}`,
    burnsRetryAttempt: true,
    backoffMs: 0,
  };
}
