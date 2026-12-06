// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The one same-origin check for a URL that arrives as DATA (a server response,
 * a listing, sessionStorage, a query string) and is about to become an `href`
 * or `src`.
 *
 * `startsWith('/') && !startsWith('//')` is not enough: browsers read `/\host`
 * as `//host`, and percent-encoded slashes or backslashes, whitespace and
 * control characters are further ways to end up off-site. So this checks the
 * raw text, its decoded form, and what `URL` actually resolves it to.
 */

/** A long URL is not a place anyone was; it is a payload. */
const MAX_SAME_ORIGIN_PATH_LENGTH = 2048;
/** Placeholder origin used only to let `URL` resolve a relative path. */
const PARSE_BASE = 'http://same-origin.invalid';

/**
 * Accept only a same-origin, relative path; anything else is `null`. The
 * accepted path is returned normalised (`/a/../b` → `/b`).
 *
 * Refused: non-strings, empty or over-long input, absolute URLs and any scheme,
 * protocol-relative `//host`, backslashes (`/\host`), encoded slashes or
 * backslashes that decode to either, whitespace and control characters, quotes
 * (the path may be interpolated into a CSS `url("…")`), and malformed escapes.
 */
export function sameOriginPath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (!raw || raw.length > MAX_SAME_ORIGIN_PATH_LENGTH) return null;
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\\\s\u0000-\u001f\u007f"'`]/.test(raw)) return null;

  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  // eslint-disable-next-line no-control-regex
  if (decoded.startsWith('//') || /[\\\u0000-\u001f\u007f]/.test(decoded) || decoded.includes('/\\')) return null;

  let url: URL;
  try {
    url = new URL(raw, PARSE_BASE);
  } catch {
    return null;
  }
  if (url.origin !== PARSE_BASE) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}
