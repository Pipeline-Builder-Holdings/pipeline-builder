// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The public header's signed-in avatar is announced. It was a bare `<span>`
 * with an `aria-label`: a generic element's label is not exposed (ARIA forbids
 * naming the generic role), so a screen reader heard two stray letters and
 * never "Signed in as …". As an image it carries its name.
 */
import { describe, it, expect, jest } from '@jest/globals';
import { render, screen } from '@testing-library/react';

jest.mock('@/hooks/useDarkMode', () => ({ useDarkMode: () => ({ isDark: false, toggle: () => {} }) }));
jest.mock('next/router', () => ({ useRouter: () => ({ asPath: '/plugins' }) }));
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({
  user: { id: 'u1', username: 'ada', email: 'ada@example.com' },
  isAuthenticated: true,
  isInitialized: true,
  isReadOnly: false,
})));

import { PublicHeader } from '../src/components/public-directory/PublicHeader';

describe('PublicHeader — signed in', () => {
  it('names the avatar for assistive technology', () => {
    render(<PublicHeader />);
    expect(screen.getByRole('img', { name: 'Signed in as ada' })).toHaveTextContent('ad');
    expect(screen.getByRole('link', { name: 'Open app' })).toBeInTheDocument();
  });
});
