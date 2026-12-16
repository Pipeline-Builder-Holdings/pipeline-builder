// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Single source of truth for "what counts as sensitive" across every masking
 * layer.
 *
 * Four layers consume this module (see `docs/observability-logs.md`):
 *
 *   L1  key-based, write-time   — winston `redactFormat` (every key, nested included)
 *   L2  value-based, write-time — winston `maskFormat` (the message and every string field)
 *   L3  value-based, ingest-time — Alloy `stage.replace` blocks  ← AUTHORITATIVE
 *   L4  value-based, read-time  — ops-center's Loki client, before serving/export
 *
 * **L3 is the guarantee, not L4.** Read-time masking only masks the DISPLAY: the
 * secret is still in Loki and still matchable, so a user can search a candidate
 * value and learn from the hit that it is present, even though the line renders
 * `[REDACTED]`. Repeat that and search becomes an oracle. Masking therefore has
 * to happen before storage for anything the search path can match; L4 exists as
 * defense in depth (a line Alloy did not ingest, a pattern added after a line
 * was stored).
 *
 * Because L3 runs inside Alloy (Go / RE2) and L1/L2/L4 run in Node, each
 * pattern carries BOTH forms and a generator emits the Alloy blocks from this
 * list — see `scripts/gen-alloy-masking.mjs`. Keeping ONE list is the point:
 * hand-synced copies drift.
 */

import { API_KEY_PREFIXES } from './api-key.js';
import { scrubAwsIdentifiersFromString } from './aws-scrub.js';
import { SENSITIVE_KEY_TERMS_ANYWHERE, SENSITIVE_KEY_TERMS_SUFFIX } from '../types/sensitive-keys.js';

export const REDACTED = '[REDACTED]';

/**
 * `SENSITIVE_KEY_PATTERN` (types/sensitive-keys.ts) as a JSON-key matcher (no anchors, no capture
 * groups): the whole quoted key must be one of the denylisted shapes. Used by the
 * `json_sensitive_field` value pattern — the read-time and Alloy ingest
 * backstop for a record written by something other than this logger.
 */
export const SENSITIVE_JSON_KEY_SOURCE =
  `(?:[A-Za-z0-9_-]*(?:${SENSITIVE_KEY_TERMS_ANYWHERE.join('|')})[A-Za-z0-9_-]*`
  + `|[A-Za-z0-9_-]*(?:${SENSITIVE_KEY_TERMS_SUFFIX.join('|')})|auth|auth_header)`;

/**
 * One secret-shaped value pattern.
 *
 * `js` is used by the Node-side layers. `re2` is the equivalent source for
 * Alloy's `stage.replace` — Go's RE2 has no lookaround, so a pattern that
 * needs it has `re2: null` and stays Node-only (L2/L4 still catch it; it just
 * isn't scrubbed before storage). `(?i)` is spelled inline for RE2 because
 * Alloy takes a bare source string, while the JS form uses the `i` flag.
 */
export interface SensitiveValuePattern {
  /** Stable identifier, used as the Alloy stage comment. */
  name: string;
  js: RegExp;
  /** RE2 source for Alloy, or null when the pattern is JS-only. */
  re2: string | null;
  /** Replacement text. `$1` keeps a leading capture (e.g. the `?token=` prefix). */
  replacement: string;
  /**
   * Alloy's `stage.replace` replaces each CAPTURE GROUP with `replace` (it does
   * not expand `$1`). A pattern whose RE2 form captures only the secret sets
   * this to what that group becomes; the generator uses it instead of
   * `replacement`.
   */
  re2Replacement?: string;
}

/**
 * Ordered — earlier patterns win, so the specific (a Stripe key) is masked
 * before the generic (a `secret=` assignment) can produce a messier result.
 */
export const SENSITIVE_VALUE_PATTERNS: readonly SensitiveValuePattern[] = [
  {
    // A PEM block spans lines, so Alloy (which replaces per line) can't see
    // the whole thing — JS-only. The BEGIN line alone is still a strong signal.
    name: 'pem_private_key',
    js: /-----BEGIN[A-Z ]*PRIVATE KEY-----[\s\S]*?-----END[A-Z ]*PRIVATE KEY-----/g,
    re2: null,
    replacement: REDACTED,
  },
  {
    name: 'pem_private_key_header',
    js: /-----BEGIN[A-Z ]*PRIVATE KEY-----/g,
    re2: '(-----BEGIN[A-Z ]*PRIVATE KEY-----)',
    replacement: REDACTED,
    re2Replacement: REDACTED,
  },
  {
    // The platform's own opaque access keys (`utils/api-key.ts`) — a user pastes
    // one into `docker login -p`, a CLI config or a request body.
    name: 'platform_access_key',
    js: new RegExp(`\\b(?:${API_KEY_PREFIXES.join('|')})_[A-Za-z0-9_-]{32,64}`, 'g'),
    re2: `\\b((?:${API_KEY_PREFIXES.join('|')})_[A-Za-z0-9_-]{32,64})`,
    replacement: REDACTED,
    re2Replacement: REDACTED,
  },
  {
    name: 'jwt',
    js: /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g,
    re2: '(eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]*)',
    replacement: REDACTED,
    re2Replacement: REDACTED,
  },
  {
    name: 'bearer_token',
    js: /bearer\s+[A-Za-z0-9._~+/-]+=*/gi,
    re2: '(?i)bearer\\s+([A-Za-z0-9._~+/-]+=*)',
    replacement: `Bearer ${REDACTED}`,
    re2Replacement: REDACTED,
  },
  {
    name: 'aws_access_key_id',
    js: /\b(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}\b/g,
    re2: '\\b((?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16})\\b',
    replacement: REDACTED,
    re2Replacement: REDACTED,
  },
  {
    name: 'stripe_key',
    js: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}\b/g,
    re2: '\\b((?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,})\\b',
    replacement: REDACTED,
    re2Replacement: REDACTED,
  },
  {
    name: 'github_token',
    js: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
    re2: '\\b(gh[pousr]_[A-Za-z0-9]{20,})\\b',
    replacement: REDACTED,
    re2Replacement: REDACTED,
  },
  {
    // Fine-grained PAT: `github_pat_` + a 22-char id + `_` + a 59-char secret.
    // The classic `gh[pousr]_` rule above does NOT cover it (`i` is not in that
    // class), so without this one a fine-grained PAT reached Loki in the clear.
    name: 'github_fine_grained_pat',
    js: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    re2: '\\b(github_pat_[A-Za-z0-9_]{20,})\\b',
    replacement: REDACTED,
    re2Replacement: REDACTED,
  },
  {
    // GitLab personal/project/group access tokens: `glpat-` + 20 chars.
    name: 'gitlab_token',
    js: /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
    re2: '\\b(glpat-[A-Za-z0-9_-]{20,})\\b',
    replacement: REDACTED,
    re2Replacement: REDACTED,
  },
  {
    name: 'slack_token',
    js: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
    re2: '\\b(xox[abprs]-[A-Za-z0-9-]{10,})\\b',
    replacement: REDACTED,
    re2Replacement: REDACTED,
  },
  {
    // AI provider keys: a tenant's bring-your-own key reaches a log in a
    // provider's error text or a pasted body. Bedrock long-term keys are `ABSK`
    // + base64 (`+`, `/`, `=` included); short-term ones `bedrock-api-key-` + base64.
    name: 'bedrock_long_term_key',
    js: /\bABSK[A-Za-z0-9+/]{20,}={0,2}/g,
    re2: '\\b(ABSK[A-Za-z0-9+/]{20,}={0,2})',
    replacement: REDACTED,
    re2Replacement: REDACTED,
  },
  {
    name: 'bedrock_short_term_key',
    js: /\bbedrock-api-key-[A-Za-z0-9+/=_-]{20,}/g,
    re2: '\\b(bedrock-api-key-[A-Za-z0-9+/=_-]{20,})',
    replacement: REDACTED,
    re2Replacement: REDACTED,
  },
  {
    // Before `openai_key`, whose `sk-` would also match it.
    name: 'anthropic_key',
    js: /\bsk-ant-[A-Za-z0-9_-]{20,}/g,
    re2: '\\b(sk-ant-[A-Za-z0-9_-]{20,})',
    replacement: REDACTED,
    re2Replacement: REDACTED,
  },
  {
    // `sk-proj-…`, `sk-svcacct-…` and the legacy bare `sk-…` (20+ characters,
    // so a word like `sk-learn` stays readable). Stripe's `sk_live_` uses `_`.
    name: 'openai_key',
    js: /\bsk-[A-Za-z0-9_-]{20,}/g,
    re2: '\\b(sk-[A-Za-z0-9_-]{20,})',
    replacement: REDACTED,
    re2Replacement: REDACTED,
  },
  {
    name: 'xai_key',
    js: /\bxai-[A-Za-z0-9]{20,}/g,
    re2: '\\b(xai-[A-Za-z0-9]{20,})',
    replacement: REDACTED,
    re2Replacement: REDACTED,
  },
  {
    // Google API keys: `AIza` + 35 characters.
    name: 'google_api_key',
    js: /\bAIza[0-9A-Za-z_-]{35}/g,
    re2: '\\b(AIza[0-9A-Za-z_-]{35})',
    replacement: REDACTED,
    re2Replacement: REDACTED,
  },
  {
    // `scheme://user:pass@host` — keep the scheme so the line stays readable.
    name: 'url_credentials',
    js: /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^:@/\s]+:[^@/\s]+@/g,
    re2: '[a-zA-Z][a-zA-Z0-9+.-]*://([^:@/\\s]+:[^@/\\s]+)@',
    replacement: `$1${REDACTED}@`,
    re2Replacement: REDACTED,
  },
  {
    // `https://<token>@host` — a bare token as an http(s) URL's user (a pasted
    // repository URL). http(s) only: an SSH user (`ssh://git@…`) is a login, not
    // a credential, and stays readable. Runs after `url_credentials`.
    name: 'http_url_userinfo',
    js: /(https?:\/\/)[^:@/\s]+@/gi,
    re2: '(?i)https?://([^:@/\\s]+)@',
    replacement: `$1${REDACTED}@`,
    re2Replacement: REDACTED,
  },
  {
    // `"<denylisted key>":"…"` in a JSON record — the stored log line is the
    // service's whole record, so a record written by anything other than this
    // logger (or a key the logger's own denylist missed) is masked by KEY here.
    // Before `inline_secret_assignment`, which stops at the first space.
    name: 'json_sensitive_field',
    js: new RegExp(`("${SENSITIVE_JSON_KEY_SOURCE}"\\s*:\\s*)"(?:[^"\\\\]|\\\\.)*"`, 'gi'),
    re2: `(?i)"${SENSITIVE_JSON_KEY_SOURCE}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`,
    replacement: `$1"${REDACTED}"`,
    re2Replacement: REDACTED,
  },
  {
    // `?token=…` / `&api_key=…` in a URL. Keeps the parameter name visible.
    name: 'url_secret_param',
    js: /([?&](?:access[_-]?token|api[_-]?key|apikey|auth|password|secret|sig|signature|token)=)[^&\s"'<>]+/gi,
    re2: '(?i)[?&](?:access[_-]?token|api[_-]?key|apikey|auth|password|secret|sig|signature|token)=([^&\\s"\'<>]+)',
    replacement: `$1${REDACTED}`,
    re2Replacement: REDACTED,
  },
  {
    // `secret=…` / `"password": "…"` style assignments in free text.
    // `&` is excluded from the value class so this can't run on after
    // `url_secret_param` and swallow the rest of a query string — the URL rule
    // has already masked those, and this one must not eat `&page=2`.
    name: 'inline_secret_assignment',
    js: /((?:aws_)?(?:secret_access_key|client_secret|api[_-]?key|apikey|password|passwd|secret|token)"?\s*[=:]\s*"?)[^\s"',;}&]+/gi,
    re2: '(?i)(?:aws_)?(?:secret_access_key|client_secret|api[_-]?key|apikey|password|passwd|secret|token)"?\\s*[=:]\\s*"?([^\\s"\',;}&]+)',
    replacement: `$1${REDACTED}`,
    re2Replacement: REDACTED,
  },
];

/**
 * Mask secret-shaped values in a single string.
 *
 * Also scrubs AWS account identifiers via {@link scrubAwsIdentifiersFromString}
 * — a hard repo rule (an AWS account id must never be persisted or surfaced),
 * composed here rather than duplicated so the two rules can't drift.
 *
 * Non-throwing and allocation-light on the common path: strings with no match
 * come back by identity.
 */
export function maskLine(input: string): string {
  if (!input) return input;
  let out = input;
  for (const { js, replacement } of SENSITIVE_VALUE_PATTERNS) {
    // `js` carries the /g flag, so reset lastIndex — a shared RegExp object is
    // stateful across calls and would otherwise skip matches intermittently.
    js.lastIndex = 0;
    out = out.replace(js, replacement);
  }
  return scrubAwsIdentifiersFromString(out);
}

/** The key words `inline_secret_assignment` treats as naming a secret. */
const SECRET_KEY_TERMS = '(?:secret_access_key|client_secret|api[_-]?key|apikey|password|passwd|secret|token)';
/** A secret-named key and its `:` / `=` end the text before a value (`password: "`). */
const SECRET_KEY_BEFORE = new RegExp(`${SECRET_KEY_TERMS}['"]?\\s*[=:]\\s*['"]?$`, 'i');
/** A variable whose NAME says it holds a secret (`DB_PASSWORD`, `NPM_TOKEN`). */
const SECRET_NAME = new RegExp(SECRET_KEY_TERMS, 'i');
/**
 * `${{ … }}` (GitHub Actions / workflow expressions) and `${ … }` (shell, compose,
 * Terraform, Spring placeholders). Single-line, bounded, no nested braces, so a stray
 * `${` cannot swallow a file. Bare `$VAR` is deliberately NOT a reference here: in a
 * properties or `.env` file `$up3rS3cret` is a literal password.
 */
const EXPRESSION_REFERENCE = /\$\{\{[^{}\n]{1,200}\}\}|\$\{[^{}\n]{1,200}\}/g;
/** A workflow expression made only of names and operators: no literal it could carry. */
const PURE_EXPRESSION_BODY = /^[\w.\s|&!()[\]*-]*$/;
/** `${NAME}` / `${var.x}` / `${a.b[0]}`: a name only (no `-`, which is a shell default). */
const PURE_VARIABLE_BODY = /^\s*[A-Za-z_][\w.[\]]*\s*$/;
/** `${NAME:-default}`, `${NAME-default}`, `:=`, `:?`, `:+` and Spring's `${NAME:default}`. */
const VARIABLE_WITH_DEFAULT = /^([A-Za-z_][\w.]*)(:[-=?+]?|[-=?+])([^]*)$/;
const ACCOUNT_ID_RUN = /\d{12}/;
/** What may stand right before / after a reference that is a value on its own ('' = line edge). */
const REFERENCE_BEFORE = /^(?:|[\s"'`=:([{,])$/;
const REFERENCE_AFTER = /^(?:|[\s"'`,;)\]}&])$/;
/**
 * Stand-in for a set-aside reference. Its leading space ends every URL and query
 * value pattern (`?token=`, `user:pass@`), and the `}` after it is excluded from the
 * first character of an assignment's value, so `TOKEN: <stand-in>` is never read as
 * a value. The control characters are stripped from the input first.
 */
const refStandIn = (i: number): string => ` }\u0001${i}\u0001{`;
const REF_STAND_IN = / ?\}\u0001(\d+)\u0001\{/g;
/**
 * A quoted value after a secret-named key — single quotes, or a double-quoted value
 * with spaces — which the shared pattern (unquoted / one `"`, stops at a space) misses.
 */
const QUOTED_SECRET_VALUE = new RegExp(`(${SECRET_KEY_TERMS}['"]?\\s*[=:]\\s*)(['"])([^'"\\n]{1,500})\\2`, 'gi');
/**
 * Words that are settings, never secrets, after a secret-named key: a workflow's
 * `permissions: { id-token: write }` or `token: false` must reach the model as-is.
 */
const SETTING_WORD_VALUE = new RegExp(`(${SECRET_KEY_TERMS}['"]?\\s*[=:]\\s*['"]?)(true|false|null|none|read|write)(?=$|[\\s"',;}&])`, 'gi');
const PEM_BEGIN = /-----BEGIN[A-Z ]{0,40}PRIVATE KEY-----/;
const PEM_END = /-----END[A-Z ]{0,40}PRIVATE KEY-----/;

/**
 * Mask every private key block whole (BEGIN line to END line, spanning lines), and a
 * block whose END line is missing — cut off by a size cap — to the end of the text.
 * A forward scan, not one `[\s\S]*?` pattern, so many BEGIN lines without an END
 * cost linear time.
 */
function maskPrivateKeys(text: string): string {
  let out = '';
  let rest = text;
  for (;;) {
    const begin = PEM_BEGIN.exec(rest);
    if (!begin) return out + rest;
    out += rest.slice(0, begin.index) + REDACTED;
    const after = rest.slice(begin.index + begin[0].length);
    const end = PEM_END.exec(after);
    if (!end) return out;
    rest = after.slice(end.index + end[0].length);
  }
}

/**
 * What a reference becomes in the masked text, or null to leave it to the shared
 * patterns (masked like any value). Kept whole only when it is a pure name and
 * masking leaves it unchanged; a default's literal is masked (or hidden outright
 * when the variable or the key it is assigned to names a secret).
 */
function keptReference(ref: string, secretContext: boolean): string | null {
  if (ACCOUNT_ID_RUN.test(ref)) return null;
  const expression = ref.startsWith('${{');
  const body = expression ? ref.slice(3, -2) : ref.slice(2, -1);
  if ((expression ? PURE_EXPRESSION_BODY : PURE_VARIABLE_BODY).test(body)) {
    return maskLine(ref) === ref ? ref : null;
  }
  const withDefault = expression ? null : VARIABLE_WITH_DEFAULT.exec(body);
  if (withDefault) {
    const [, name, operator, fallback] = withDefault;
    const shown = fallback === '' ? '' : secretContext || SECRET_NAME.test(name) ? REDACTED : maskLine(fallback);
    return `\${${name}${operator}${shown}}`;
  }
  // Any other expression may hold a literal: masked in place, or — as a secret's
  // value — left to the shared patterns, which mask it whole.
  return secretContext ? null : maskLine(ref);
}

/** {@link maskRepositoryText} for one line (no PEM block left in it). */
function maskRepositoryLine(line: string): string {
  const refs: string[] = [];
  const standIn = (kept: string): string => refStandIn(refs.push(kept) - 1);
  let out = line.replace(EXPRESSION_REFERENCE, (ref: string, offset: number) => {
    // Only a reference standing on its own is set aside: one joined to other text
    // (`://${USER}:literal@`, `?token=${X}literal`, `pw${SUFFIX}@`) is part of a
    // larger value, and taking it out would hide that value's literal part from
    // the patterns — so it is left to them, masked with its value.
    if (!REFERENCE_BEFORE.test(line[offset - 1] ?? '') || !REFERENCE_AFTER.test(line[offset + ref.length] ?? '')) return ref;
    const kept = keptReference(ref, SECRET_KEY_BEFORE.test(line.slice(0, offset)));
    return kept === null ? ref : standIn(kept);
  });
  out = out.replace(SETTING_WORD_VALUE, (_m, before: string, word: string) => before + standIn(word));
  out = out.replace(QUOTED_SECRET_VALUE, (match: string, before: string, quote: string, value: string) =>
    value.replace(REF_STAND_IN, '').trim() === '' ? match : `${before}${quote}${REDACTED}${quote}`);
  const masked = maskLine(out);
  const restored = refs.length === 0 ? masked : masked.replace(REF_STAND_IN, (_, i: string) => refs[Number(i)] ?? '');
  // A stand-in a pattern masked part of loses its reference (masked, never leaked):
  // drop its leftover control characters.
  return restored.includes('\u0001') ? restored.replace(/\u0001/g, '') : restored;
}

/**
 * Mask a REPOSITORY file's text before a model sees it: {@link maskLine}'s secret
 * values plus repository forms (single-quoted and spaced values, shell/Spring
 * defaults, cut-off private keys), with pure references kept intact.
 *
 * Build and CI files refer to secrets constantly — `NPM_TOKEN: ${{ secrets.NPM_TOKEN }}`
 * — and those names are exactly what a drafted pipeline needs, while the shared
 * `inline_secret_assignment` pattern reads `${{` as the start of a literal value and
 * leaves `NPM_TOKEN: [REDACTED] secrets.NPM_TOKEN }}`: nothing hidden, the file
 * corrupted. Not fixed in the shared pattern itself: log masking would then pass a
 * real value that happens to start with `$`. Here a reference that is only a name
 * is set aside, the UNCHANGED shared patterns run, and it comes back; anything a
 * reference carries besides a name (`${DB_PASSWORD:-hunter2}`, a quoted literal) is
 * masked. Line by line — the shared patterns are written for one log line, and
 * across a newline `token:\n  description:` would read as an assignment.
 */
export function maskRepositoryText(input: string): string {
  if (!input) return input;
  const text = maskPrivateKeys(input.includes('\u0001') ? input.replace(/\u0001/g, '') : input);
  return text.split('\n').map(maskRepositoryLine).join('\n');
}

/**
 * Does this string look like it CONTAINS a secret? Used to reject log-search
 * terms, closing the other end of the oracle described at the top of this file:
 * masking the result is pointless if the query itself can confirm a guess.
 */
export function looksSensitive(input: string): boolean {
  if (!input) return false;
  return maskLine(input) !== input;
}
