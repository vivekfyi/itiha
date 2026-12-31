import { describe, expect, it } from 'vitest';
import {
  assertNoSecrets,
  runScrubberSelfTest,
  scrubText,
  scrubValue,
  shannonEntropy,
  truncatePayload,
} from '../src/scrubber/index.js';

describe('secret scrubber', () => {
  it('passes built-in self test', () => {
    const res = runScrubberSelfTest();
    expect(res.passed).toBe(true);
  });

  it('redacts known token patterns deterministically without leaking secret substrings', () => {
    const fakeKey = ['sk', 'ant', 'api03', 'Zx9Yv8Wu7Ts6Rq5Po4Nm3Lk2Ji1Hg0Fe'].join('-');
    const fakeGh = ['ghp', 'aBcDeFgHiJkLmNoPqRsTuVwXyZ012345'].join('_');
    const fakeJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const input = `key=${fakeKey} gh=${fakeGh} jwt=${fakeJwt} again=${fakeKey}`;

    const res = scrubText(input);
    expect(res.text).not.toContain(fakeKey);
    expect(res.text).not.toContain(fakeGh);
    expect(res.text).not.toContain(fakeJwt);
    expect(res.rulesHit).toContain('ANTHROPIC_KEY');
    expect(res.rulesHit).toContain('GITHUB_TOKEN');
    expect(res.rulesHit).toContain('JWT');

    // Same secret maps to the exact same redaction hash token
    const matches = res.text.match(/\[REDACTED:ANTHROPIC_KEY:[a-f0-9]{8}\]/g) ?? [];
    expect(matches.length).toBe(2);
    expect(matches[0]).toBe(matches[1]);
  });

  it('redacts .env assignments, URI credentials, and bearer headers', () => {
    const input = [
      'POSTGRES_PASSWORD="ultraSecretDbPass123"',
      'DATABASE_URL=postgres://admin:myPass999@db.internal:5432/app',
      'Authorization: Bearer abcdefghijklmnopqrstuvwxyz123456',
    ].join('\n');
    const res = scrubText(input);
    expect(res.text).not.toContain('ultraSecretDbPass123');
    expect(res.text).not.toContain('myPass999');
    expect(res.text).not.toContain('abcdefghijklmnopqrstuvwxyz123456');
    expect(res.redactions).toBeGreaterThanOrEqual(3);
  });

  it('preserves git SHAs, UUIDs, and ULIDs from entropy false positives', () => {
    const sha = '8f434346648f6b96df89dda901c5176b10a6d839';
    const uuid = '550e8400-e29b-41d4-a716-446655440000';
    const ulid = '01JFV8K9X2M3N4P5Q6R7S8T9VW';
    const res = scrubText(`commit ${sha} id ${uuid} ulid ${ulid}`);
    expect(res.text).toContain(sha);
    expect(res.text).toContain(uuid);
    expect(res.text).toContain(ulid);
    expect(res.redactions).toBe(0);
  });

  it('catches high-entropy unknown secrets', () => {
    const randomToken = 'q7Z9xM2kL8pR4vN6bT1cW5yF3jH0dG9sA8eU';
    expect(shannonEntropy(randomToken)).toBeGreaterThan(4.5);
    const res = scrubText(`token value is ${randomToken}`);
    expect(res.text).not.toContain(randomToken);
    expect(res.rulesHit).toContain('HIGH_ENTROPY');
  });

  it('deep-scrubs nested JSON objects', () => {
    const fakeKey = ['ghp', '1234567890ABCDEFGHIJKLMNOPQRSTUV'].join('_');
    const res = scrubValue({ nested: [{ msg: `use ${fakeKey}` }], count: 3 });
    expect(res.value.nested[0]?.msg).not.toContain(fakeKey);
    expect(res.value.count).toBe(3);
    expect(res.redactions).toBe(1);
  });

  it('throws on assertNoSecrets when unredacted token remains', () => {
    const fakeKey = ['sk', 'ant', 'api03', 'Zx9Yv8Wu7Ts6Rq5Po4Nm3Lk2Ji1Hg0Fe'].join('-');
    expect(() => assertNoSecrets(`{"x":"${fakeKey}"}`)).toThrow(/Egress secret assertion failed/);
    expect(() => assertNoSecrets(`{"x":"[REDACTED:ANTHROPIC_KEY:12345678]"}`)).not.toThrow();
  });

  it('truncates oversized payloads and strips image data URIs', () => {
    const huge = 'a'.repeat(5000);
    const t = truncatePayload(huge, 1024);
    expect(t.truncated).toBe(true);
    expect(t.originalBytes).toBe(5000);
    expect(t.content).toContain('truncated');

    const img = `before data:image/png;base64,${'A'.repeat(300)} after`;
    const tImg = truncatePayload(img, 4096);
    expect(tImg.truncated).toBe(true);
    expect(tImg.content).toContain('[STRIPPED_IMAGE_DATA_URI:');
    expect(tImg.content).toContain('before ');
    expect(tImg.content).toContain(' after');
  });
});
