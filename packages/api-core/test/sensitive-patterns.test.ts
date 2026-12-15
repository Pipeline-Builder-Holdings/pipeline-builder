// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Masking corpus for the Logs surface.
 *
 * These lines are the shape of what actually reaches Loki after promtail's
 * `output: { source: msg }` rewrite — free text, not structured metadata — so
 * key-based redaction never sees them. Every case here must be masked before a
 * tenant can read or export it.
 */

import { describe, it, expect } from '@jest/globals';

import { SENSITIVE_KEY_PATTERN } from '../src/types/sensitive-keys.js';
import {
  maskRepositoryText,
  SENSITIVE_VALUE_PATTERNS,
  looksSensitive,
  maskLine,
} from '../src/utils/sensitive-patterns.js';

const REDACTED = '[REDACTED]';

describe('maskLine', () => {
  // The stored line is the service's whole JSON record now, so a secret can sit
  // in any field, not just the message. Masking still covers the whole line and
  // leaves it valid JSON.
  it('masks secrets anywhere in a stored JSON record and keeps it parseable', () => {
    const record = {
      level: 'warn',
      message: 'upstream call failed',
      error: 'Authorization: Bearer sk-abc123DEF456ghi rejected',
      token: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.abc-DEF_123',
      requestId: 'req-1',
    };
    const masked = maskLine(JSON.stringify(record));
    expect(masked).not.toContain('sk-abc123DEF456ghi');
    expect(masked).not.toContain('eyJzdWIiOiIxMjMifQ');
    const parsed = JSON.parse(masked) as Record<string, string>;
    expect(parsed.requestId).toBe('req-1');
    expect(parsed.message).toBe('upstream call failed');
  });

  it('masks a bare token as the user of an http(s) URL (a pasted gitUrl), keeping an SSH user', () => {
    const line = maskLine('generate gitUrl=https://deploytoken123@gitlab.example.com/acme/app and http://u@h.example/x');
    expect(line).not.toContain('deploytoken123');
    expect(line).toContain('https://[REDACTED]@gitlab.example.com/acme/app');
    expect(line).toContain('http://[REDACTED]@h.example/x');
    expect(maskLine('ssh://git@github.com/acme/app.git git@github.com:acme/app.git')).toBe('ssh://git@github.com/acme/app.git git@github.com:acme/app.git');
  });

  it.each([
    ['JWT', 'auth ok for eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.abc-DEF_123'],
    ['bearer header', 'upstream call with Authorization: Bearer sk-abc123DEF456ghi'],
    ['AWS access key id', 'assumed role using AKIAIOSFODNN7EXAMPLE'],
    ['Stripe live key', 'charge failed for sk_live_51H8xQ2abcdefGHIJ'],
    ['GitHub token', 'clone failed: ghp_16CharactersAndThenSomeMore123'],
    ['GitHub fine-grained PAT', 'clone failed: github_pat_11ABCDEFG0abcdefghijkl_AbCdEf0123456789ghIJklMNop'],
    ['GitLab PAT', 'clone failed: glpat-abcdefghij0123456789'],
    ['Slack token', 'notify failed xoxb-123456789012-abcdefghij'],
    ['postgres URL credentials', 'connect postgres://appuser:hunter2@db:5432/pb'],
    ['mongodb+srv URL credentials', 'connect mongodb+srv://svc:p%40ss@cluster0.mongodb.net'],
    ['query-string token', 'GET /api/thing?token=abc123XYZ&page=2'],
    ['query-string api_key', 'GET /v1/x?api_key=9f8e7d6c5b4a'],
    ['inline assignment', 'starting worker with client_secret=super-sekrit-value'],
    ['PEM header', 'loaded -----BEGIN RSA PRIVATE KEY----- from disk'],
  ])('masks %s', (_label, line) => {
    const masked = maskLine(line);
    expect(masked).toContain(REDACTED);
    expect(masked).not.toBe(line);
  });

  it('keeps the surrounding line readable rather than nuking it', () => {
    // A masked line still has to be useful for debugging — the parameter name,
    // the scheme and the path all survive; only the secret goes.
    expect(maskLine('GET /api/thing?token=abc123XYZ&page=2'))
      .toBe(`GET /api/thing?token=${REDACTED}&page=2`);
    expect(maskLine('connect postgres://appuser:hunter2@db:5432/pb'))
      .toBe(`connect postgres://${REDACTED}@db:5432/pb`);
  });

  it('scrubs AWS account ids (composed from aws-scrub, a hard repo rule)', () => {
    expect(maskLine('arn:aws:kms:us-east-1:123456789012:key/abc')).not.toContain('123456789012');
  });

  it('leaves ordinary log lines untouched', () => {
    const benign = 'Pipeline run 42 completed in 1830ms for org acme';
    expect(maskLine(benign)).toBe(benign);
  });

  it('is stable across repeated calls (global regexes must not carry lastIndex)', () => {
    const line = 'token=abc123XYZ and token=def456UVW';
    const first = maskLine(line);
    // A stateful /g RegExp shared between calls skips matches on alternate runs;
    // this is the regression guard for that.
    expect(maskLine(line)).toBe(first);
    expect(first).not.toContain('abc123XYZ');
    expect(first).not.toContain('def456UVW');
  });

  it('is idempotent — masking an already-masked line changes nothing', () => {
    const once = maskLine('Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJhIjoxfQ.sig');
    expect(maskLine(once)).toBe(once);
  });

  it('handles empty input', () => {
    expect(maskLine('')).toBe('');
  });
});

describe('platform access keys and key-named JSON fields', () => {
  const PAT = 'pb_pat_0123456789abcdef0123456789abcdef0123456789a';
  const SA = 'pb_sa_ZYXWVUTSRQPONMLKJIHGFEDCBA9876543210-_abcdef';

  it.each([
    ['docker login', `docker login -u x -p ${PAT} registry.example.com`],
    ['JSON value under an innocuous key', JSON.stringify({ key: PAT })],
    ['free text', `presented ${SA} was revoked`],
  ])('masks a pb_pat_/pb_sa_ key in %s', (_label, line) => {
    const masked = maskLine(line);
    expect(masked).not.toContain(PAT);
    expect(masked).not.toContain(SA);
    expect(masked).toContain(REDACTED);
  });

  it.each(['stripe_key', 'stripeSecret', 'mongo_uri', 'mongodbUri'])(
    'masks the JSON field %s, which the key denylist already covers',
    (key) => {
      expect(SENSITIVE_KEY_PATTERN.test(key)).toBe(true);
      const masked = maskLine(JSON.stringify({ [key]: 'v4lue-that-is-plain' }));
      expect(masked).not.toContain('v4lue-that-is-plain');
    },
  );
});

describe('looksSensitive', () => {
  it('flags a search term that is itself a secret', () => {
    // Closes the other end of the masking oracle: masking the RESULT is
    // pointless if a user can confirm a guess from whether it matched.
    expect(looksSensitive('sk_live_51H8xQ2abcdefGHIJ')).toBe(true);
    expect(looksSensitive('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.zzz')).toBe(true);
    // Fine-grained GitHub and GitLab PATs: the search-oracle half of the
    // defence, and the half that was missing until the prefixes were added.
    expect(looksSensitive('github_pat_11ABCDEFG0abcdefghijkl_AbCdEf0123456789ghIJklMNop')).toBe(true);
    expect(looksSensitive('glpat-abcdefghij0123456789')).toBe(true);
  });

  it('allows an ordinary search term', () => {
    expect(looksSensitive('connection refused')).toBe(false);
    expect(looksSensitive('pipeline-42')).toBe(false);
  });
});

/**
 * AI provider keys: a tenant's bring-your-own key reaches logs in a provider's
 * error text or a pasted request body. Fixtures are BUILT, never literal.
 */
describe('AI provider keys', () => {
  const body = (n: number): string => 'Ab3_'.repeat(Math.ceil(n / 4)).slice(0, n);
  const b64 = (n: number): string => 'Qm9/c+3Z'.repeat(Math.ceil(n / 8)).slice(0, n);
  const cases: Array<[string, string]> = [
    ['bedrock_long_term_key', `ABSK${b64(60)}==`],
    ['bedrock_short_term_key', `bedrock-api-key-${b64(80)}`],
    ['anthropic_key', `sk-ant-api03-${body(40)}`],
    ['openai_key', `sk-proj-${body(40)}`],
    ['openai_key', `sk-${body(48)}`],
    ['xai_key', `xai-${'Ab3d'.repeat(20)}`],
    ['google_api_key', `AIza${body(35)}`],
  ];

  it.each(cases)('%s is masked whole in free text, by maskLine and its RE2 twin', (name, key) => {
    const line = `provider call failed using ${key} for org`;
    expect(maskLine(line)).toBe(`provider call failed using ${REDACTED} for org`);
    const pattern = SENSITIVE_VALUE_PATTERNS.find((p) => p.name === name);
    expect(pattern?.re2).toBeTruthy();
    const match = new RegExp(pattern!.re2!).exec(line);
    expect(match?.[1]).toBe(key);
  });

  it('leaves ordinary words that merely start like a key alone', () => {
    for (const line of ['use sk-learn for that', 'xai-sdk is a package', 'ABSK is a prefix']) {
      expect(maskLine(line)).toBe(line);
    }
  });
});

describe('promtail portability', () => {
  it('every RE2 source compiles and is lookaround-free', () => {
    // Go's RE2 has no lookaround. A pattern needing it must declare `re2: null`
    // and stay Node-side rather than silently failing to load in promtail.
    for (const p of SENSITIVE_VALUE_PATTERNS) {
      if (p.re2 === null) continue;
      expect(p.re2).not.toMatch(/\(\?[=!<]/);
      expect(() => new RegExp(p.re2!.replace(/^\(\?i\)/, ''))).not.toThrow();
    }
  });

  it('exposes at least one ingest-maskable pattern per high-risk credential class', () => {
    const named = new Set(SENSITIVE_VALUE_PATTERNS.filter((p) => p.re2 !== null).map((p) => p.name));
    for (const required of [
      'jwt', 'bearer_token', 'aws_access_key_id', 'url_credentials', 'url_secret_param',
      'github_token', 'github_fine_grained_pat', 'gitlab_token', 'stripe_key', 'slack_token',
      'bedrock_long_term_key', 'bedrock_short_term_key', 'anthropic_key', 'openai_key', 'xai_key', 'google_api_key',
    ]) {
      expect(named).toContain(required);
    }
  });
});

/**
 * maskRepositoryText: what a model may see of a repository's build / CI file.
 * Literal secret values are masked as maskLine masks them (plus repository forms:
 * quoted values, reference defaults, cut-off keys); a reference that is only a
 * NAME (`${{ secrets.X }}`, `${VAR}`) survives whole — the shared
 * inline_secret_assignment pattern used to leave `NPM_TOKEN: [REDACTED] secrets.NPM_TOKEN }}`.
 */
describe('maskRepositoryText', () => {
  it.each([
    ['a GitHub Actions secret reference', '      NPM_TOKEN: ${{ secrets.NPM_TOKEN }}'],
    ['a reference under a sensitive key', '        password: ${{ secrets.DOCKERHUB_PASSWORD }}'],
    ['two references on one line', '      token: ${{ secrets.A }} secret: ${{ secrets.B }}'],
    ['a shell / compose interpolation', '  API_KEY=${API_KEY}'],
    ['an empty templated default', '  password: ${DB_PASSWORD:-}'],
    ['a non-secret default', '  PORT: ${PORT:-8080}'],
    ['a dashed workflow name', '  node-version: ${{ matrix.node-version }}'],
    ['a workflow condition with a quoted literal', "  if: ${{ github.ref == 'refs/heads/main' }}"],
    ['Terraform interpolation', '  bucket = "${aws_s3_bucket.logs.arn}/${var.prefix}"'],
    ['a reference as a query parameter', '  - run: curl "https://h/api?token=${{ secrets.T }}&page=2"'],
    ['a quoted reference under a sensitive key', '  password: "${{ secrets.DB_PASSWORD }}"'],
    ['a workflow permission', '  id-token: write'],
    ['a boolean setting', '  token: false'],
    ['ordinary build text', '        run: mvn -B verify -Dtoken.skip=true'],
    ['package.json scripts', '{"scripts":{"build":"tsc -p .","test":"jest --coverage"}}'],
  ])('REGRESSION: keeps %s intact', (_label, line) => {
    expect(maskRepositoryText(line)).toBe(line);
  });

  it('documents the corruption it avoids: maskLine alone mangles the reference', () => {
    expect(maskLine('      NPM_TOKEN: ${{ secrets.NPM_TOKEN }}')).toBe('      NPM_TOKEN: [REDACTED] secrets.NPM_TOKEN }}');
  });

  it.each([
    ['an AWS access key id', '  AWS_ACCESS_KEY_ID: AKIAIOSFODNN7EXAMPLE', '  AWS_ACCESS_KEY_ID: [REDACTED]'],
    ['a GitHub token', '  token: ghp_1234567890abcdefghijklmnopqrstuvwxyzAB', '  token: [REDACTED]'],
    ['credentials in a URL', '  - git clone https://user:s3cr3tP4ss@github.com/acme/app.git', '  - git clone https://[REDACTED]@github.com/acme/app.git'],
    ['an inline assignment', '  API_KEY=sk9f8d7s6a5d4f3g2h1j0klmnbvcxz', '  API_KEY=[REDACTED]'],
    ['a literal YAML password', '      password: hunter2-very-secret', '      password: [REDACTED]'],
    ['a bearer header', '  curl -H "Authorization: Bearer abc.def.ghi" https://x', '  curl -H "Authorization: Bearer [REDACTED]" https://x'],
  ])('masks %s exactly as maskLine does', (_label, line, expected) => {
    expect(maskRepositoryText(line)).toBe(expected);
    expect(maskRepositoryText(line)).toBe(maskLine(line));
  });

  it('masks a literal next to a kept reference, on one line and across lines', () => {
    expect(maskRepositoryText('  token: ${{ secrets.T }} password: hunter2-x'))
      .toBe('  token: ${{ secrets.T }} password: [REDACTED]');
    const file = ['env:', '  NPM_TOKEN: ${{ secrets.NPM_TOKEN }}', '  REGISTRY_PASSWORD: plaintext-oops', ''].join('\n');
    expect(maskRepositoryText(file)).toBe(['env:', '  NPM_TOKEN: ${{ secrets.NPM_TOKEN }}', '  REGISTRY_PASSWORD: [REDACTED]', ''].join('\n'));
  });

  it('masks a private key block whole, references inside it included', () => {
    const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEow${X}abc\n-----END RSA PRIVATE KEY-----';
    expect(maskRepositoryText(pem)).toBe('[REDACTED]');
  });

  it('REGRESSION: text that already holds the stand-in shape is never shortened or confused with a reference', () => {
    // Restoring by index used to turn a pre-existing `}\u00019\u0001{` into '' (no ref 9).
    // Control characters are dropped first, so nothing in the input can pose as a stand-in.
    const odd = 'a\u0001b ${{ secrets.X }} }\u00019\u0001{ password: hunter2-x';
    expect(maskRepositoryText(odd)).toBe('ab ${{ secrets.X }} }9{ password: [REDACTED]');
  });

  it('never leaks its stand-in into the output', () => {
    expect(maskRepositoryText('token: ${{ secrets.X }} and ${Y}')).not.toMatch(/\u0001/);
  });

  it('does not let a stray `${` swallow the rest of a file (single-line, bounded)', () => {
    const text = 'echo ${unterminated\npassword: hunter2-x';
    expect(maskRepositoryText(text)).toBe('echo ${unterminated\npassword: [REDACTED]');
  });

  // Found by review: anything a reference carries besides a name is a literal.
  it.each([
    ['a compose default under a secret key', '  POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:-SuperS3cretValue}', '  POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:-[REDACTED]}'],
    ['a token-shaped default', '  GH: ${GH_TOKEN:-ghp_1234567890abcdefghijklmnopqrstuvwxyzAB}', '  GH: ${GH_TOKEN:-[REDACTED]}'],
    ['an access key as an assigned default', '  K: ${AWS_KEY:=AKIAIOSFODNN7EXAMPLE}', '  K: ${AWS_KEY:=[REDACTED]}'],
    ['URL credentials in a default', '  R: ${REPO_URL:-https://ci:s3cr3tP4ss@github.com/a/b.git}', '  R: ${REPO_URL:-https://[REDACTED]@github.com/a/b.git}'],
    ['a shell default without a colon', '  secret=${SECRET-hunter2}', '  secret=${SECRET-[REDACTED]}'],
    ['a Spring placeholder default', '  password: ${DB_PASSWORD:hunter2}', '  password: ${DB_PASSWORD:[REDACTED]}'],
    ['an account id as a default', '  ACCOUNT=${CDK_DEFAULT_ACCOUNT:-123456789012}', '  ACCOUNT=${CDK_DEFAULT_ACCOUNT:-[REDACTED]}'],
    ['an account id in an expression literal', "  role: ${{ 'arn:aws:iam::123456789012:role/deploy' }}", "  role: ${{ 'arn:aws:iam::[REDACTED]:role/deploy' }}"],
    ['a token where a name belongs', '  TOKEN=${{ ghp_1234567890abcdefghijklmnopqrstuvwxyzAB }}', '  TOKEN=[REDACTED] [REDACTED] }}'],
    ['a single-quoted secret', "  password: 'hunter2-very-secret'", "  password: '[REDACTED]'"],
    ['a double-quoted secret with a space', '  password: "hunter two"', '  password: "[REDACTED]"'],
    ['a secret quoted after a reference', '  password: "${{ secrets.P }}-and-literal"', '  password: "[REDACTED]"'],
  ])('REGRESSION: masks %s', (_label, line, expected) => {
    expect(maskRepositoryText(line)).toBe(expected);
  });

  // Found by security review: a reference joined to a literal must not hide the literal.
  it.each([
    ['a variable user before a literal URL password', '  DATABASE_URL: postgres://${POSTGRES_USER}:Pr0dDbPassw0rd@db:5432/app', '  DATABASE_URL: postgres://[REDACTED]@db:5432/app'],
    ['a literal URL password ending in a variable', '  URL: postgres://admin:Sup3rS3cretPw${SUFFIX}@db:5432/app', '  URL: postgres://[REDACTED]@db:5432/app'],
    ['a query token continuing after a variable', '  - run: curl https://api.x.com/v1?token=${X}abcdef123456', '  - run: curl https://api.x.com/v1?token=[REDACTED]'],
    // Joined to the URL, the reference is left to the shared patterns: garbled, never leaked.
    ['a reference as a URL password', '  - run: git push https://x-access-token:${{ secrets.GITHUB_TOKEN }}@github.com/o/r.git', '  - run: git push https://x-access-token:[REDACTED] secrets.GITHUB_TOKEN }}@github.com/o/r.git'],
  ])('REGRESSION: masks %s exactly as maskLine does', (_label, line, expected) => {
    expect(maskRepositoryText(line)).toBe(expected);
    expect(maskRepositoryText(line)).toBe(maskLine(line));
  });

  it('masks a reference with nested braces under a secret key (masked, never kept)', () => {
    expect(maskRepositoryText("  password: ${{ format('{0}', secrets.P) }}")).toMatch(/^ {2}password: \[REDACTED\]/);
  });

  it('REGRESSION: never reads a key at the end of one line as assigned the next line', () => {
    const action = ['inputs:', '  token:', '    description: GitHub token', '    required: true'].join('\n');
    expect(maskRepositoryText(action)).toBe(action);
    const perms = ['permissions:', '  id-token: write', '  contents: read'].join('\n');
    expect(maskRepositoryText(perms)).toBe(perms);
  });

  it('masks a private key cut off before its END line to the end of the text', () => {
    expect(maskRepositoryText('key: |\n  -----BEGIN PRIVATE KEY-----\n  MIIabc\n  MIIdef')).toBe('key: |\n  [REDACTED]');
  });

  it('REGRESSION (CodeQL js/polynomial-redos): many BEGIN lines without an END cost linear time', () => {
    const text = '-----BEGIN PRIVATE KEY-----\n'.repeat(20_000);
    const started = Date.now();
    expect(maskRepositoryText(text)).toBe('[REDACTED]');
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it('masks two private key blocks and keeps the text between them', () => {
    const k = '-----BEGIN EC PRIVATE KEY-----\nabc\n-----END EC PRIVATE KEY-----';
    expect(maskRepositoryText(`a: ${k}\nb: \${{ secrets.B }}\nc: ${k}`)).toBe('a: [REDACTED]\nb: ${{ secrets.B }}\nc: [REDACTED]');
  });

  it('REGRESSION (CodeQL js/redos): a quoted run of many references is kept, fast', () => {
    const line = `  password: "${Array.from({ length: 30 }, () => '${{ secrets.P }}').join(' ')}"`;
    expect(maskRepositoryText(line)).toBe(line);
  });

  it('keeps references after a masked private key block', () => {
    const text = 'key: |\n  -----BEGIN PRIVATE KEY-----\n  abc\n  -----END PRIVATE KEY-----\nnext: ${{ secrets.X }}';
    expect(maskRepositoryText(text)).toBe('key: |\n  [REDACTED]\nnext: ${{ secrets.X }}');
  });

  it('returns empty input unchanged', () => {
    expect(maskRepositoryText('')).toBe('');
  });
});
