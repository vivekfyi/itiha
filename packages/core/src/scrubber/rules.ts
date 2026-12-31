export interface SecretRule {
  id: string;
  pattern: RegExp;
  /** Which capture group holds the secret value to redact (0 = whole match). */
  secretGroup?: number;
}

export const SECRET_RULES: SecretRule[] = [
  {
    id: 'PEM_PRIVATE_KEY',
    pattern: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/g,
  },
  {
    id: 'ANTHROPIC_KEY',
    pattern: /\bsk-ant-(?:api\d{2}-)?[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    id: 'OPENAI_KEY',
    pattern: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{24,}\b/g,
  },
  {
    id: 'AWS_ACCESS_KEY',
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  {
    id: 'GITHUB_TOKEN',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  },
  {
    id: 'GITHUB_PAT',
    pattern: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
  },
  {
    id: 'SLACK_TOKEN',
    pattern: /\bxox[baprs]-[0-9]{8,}-[A-Za-z0-9-]{16,}\b/g,
  },
  {
    id: 'GOOGLE_API_KEY',
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g,
  },
  {
    id: 'GITLAB_TOKEN',
    pattern: /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    id: 'STRIPE_LIVE_KEY',
    pattern: /\b(?:sk|rk)_live_[0-9A-Za-z]{16,}\b/g,
  },
  {
    id: 'NPM_TOKEN',
    pattern: /\bnpm_[A-Za-z0-9]{30,}\b/g,
  },
  {
    id: 'JWT',
    pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  },
  {
    id: 'BEARER_HEADER',
    pattern: /(Authorization\s*[:=]\s*Bearer\s+)([A-Za-z0-9._~+/=-]{16,})/gi,
    secretGroup: 2,
  },
  {
    id: 'URI_PASSWORD',
    pattern: /([a-z][a-z0-9+.-]*:\/\/[^:\s/'"]+:)(?!\[REDACTED:)([^\s@'"]{4,})(@)/gi,
    secretGroup: 2,
  },
  {
    id: 'ENV_SECRET',
    pattern: /(\b[A-Z0-9_]*(?:API_KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIALS?|PRIVATE_KEY|ACCESS_KEY|AUTH_KEY)[A-Z0-9_]*\s*[:=]\s*["']?)(?!\[REDACTED:)([^\s"'`,;\]]{8,})/gi,
    secretGroup: 2,
  },
];
