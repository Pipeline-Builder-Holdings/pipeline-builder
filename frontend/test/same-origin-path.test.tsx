// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * One same-origin check for every link or image URL that arrives as data. The
 * old checks (`startsWith('/') && !startsWith('//')`) let `/\host` through,
 * which browsers normalise to `//host` — an off-site link (or image beacon).
 */
import { describe, it, expect, jest } from '@jest/globals';
import { act, render, screen } from '@testing-library/react';

jest.mock('@/generated/plugin-icons', () => ({ __esModule: true, PLUGIN_ICONS: {} }));

import { sameOriginPath } from '../src/lib/same-origin';
import { safeExternalUrl } from '../src/lib/public-directory/links';
import { QuotaExceededNotice } from '../src/components/ui/QuotaBanner';
import { PluginIdentity } from '../src/components/public-directory/PluginIcon';
import { card } from './helpers/publicDirectoryFixtures';

const HOSTILE: Array<[string, string]> = [
  ['protocol-relative', '//evil.example/x'],
  ['backslash host', '/\\evil.example'],
  ['encoded slash', '/%2F%2Fevil.example'],
  ['encoded backslash', '/%5Cevil.example'],
  ['tab', '/\t/evil.example'],
  ['newline', '/a\n//evil'],
  ['control char', '/a\u0000b'],
  ['malformed escape', '/a/%E0%A4%A'],
  ['absolute URL', 'https://evil.example/'],
  ['scheme', 'javascript:alert(1)'],
  ['relative', 'dashboard'],
  ['quote (breaks a CSS url())', '/icon".png'],
];

describe('sameOriginPath', () => {
  it.each(HOSTILE)('refuses %s', (_label, input) => {
    expect(sameOriginPath(input)).toBeNull();
  });

  it('accepts and normalises an in-app path', () => {
    expect(sameOriginPath('/dashboard/usage?tab=billing#x')).toBe('/dashboard/usage?tab=billing#x');
    expect(sameOriginPath('/a/../b')).toBe('/b');
  });

  it('refuses non-strings and over-long input', () => {
    expect(sameOriginPath(undefined)).toBeNull();
    expect(sameOriginPath(42)).toBeNull();
    expect(sameOriginPath(`/${'a'.repeat(5000)}`)).toBeNull();
  });
});

describe('every data-supplied URL goes through it', () => {
  it('safeExternalUrl refuses /\\host', () => {
    expect(safeExternalUrl('/\\evil.example')).toBeNull();
    expect(safeExternalUrl('/api/public/x')).toBe('/api/public/x');
  });

  it('the quota notice upgrade link never follows /\\host', () => {
    render(<QuotaExceededNotice />);
    act(() => {
      window.dispatchEvent(new CustomEvent('quota-exceeded', { detail: { message: 'm', upgradeUrl: '/\\evil.example.com' } }));
    });
    expect(screen.getByRole('link', { name: /upgrade tier/i })).toHaveAttribute('href', '/dashboard/usage?tab=billing');
  });

  it('an uploaded plugin icon at /\\host is not loaded', () => {
    render(<PluginIdentity listing={card({ iconKind: 'uploaded', iconUrl: '/\\evil.example/x.png', iconKey: null })} />);
    expect(screen.queryByTestId('plugin-icon-uploaded')).not.toBeInTheDocument();
  });

  it('an uploaded plugin icon on our origin is loaded', () => {
    const { container } = render(<PluginIdentity listing={card({ iconKind: 'uploaded', iconUrl: '/api/public/icons/a.png', iconKey: null })} />);
    expect(container.querySelector('img')).toHaveAttribute('src', '/api/public/icons/a.png');
  });
});
