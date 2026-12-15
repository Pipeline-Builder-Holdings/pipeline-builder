// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The API catalog lists "every service reachable through the gateway". It must
 * not drift from the gateway: every `/api/<prefix>` the nginx route table
 * serves is named on the page (bar `/api/public`, the anonymous link-landing
 * endpoints, which are not an integration surface).
 */

import { describe, it, expect, jest } from '@jest/globals';
import { readFileSync } from 'fs';
import { join } from 'path';
import { render, screen } from '@testing-library/react';

jest.mock('@/hooks/useAuthGuard', () => require('./helpers/pageMocks').authGuardModule());
jest.mock('@/components/ui/DashboardLayout', () => require('./helpers/pageMocks').dashboardLayoutModule());

import ApiCatalogPage from '../pages/dashboard/api-catalog';

const NGINX = join(__dirname, '..', '..', 'deploy', 'local', 'docker', 'nginx', 'nginx.conf');

function gatewayPrefixes(): string[] {
  const conf = readFileSync(NGINX, 'utf8');
  const out = new Set<string>();
  for (const m of conf.matchAll(/location\s+(?:[~^=]+\s+)?\^?(\/api\/[a-z0-9-]+)/g)) if (m[1]) out.add(m[1]);
  out.delete('/api/public');
  return [...out].sort();
}

describe('API catalog — gateway routes', () => {
  it('names every /api prefix the gateway serves', () => {
    const prefixes = gatewayPrefixes();
    expect(prefixes.length).toBeGreaterThan(10);
    render(<ApiCatalogPage />);
    const shown = new Set(screen.getAllByText(/^\/api\//).map((el) => el.textContent));
    expect(prefixes.filter((p) => !shown.has(p))).toEqual([]);
  });

  it('does not tell integrators to scope requests with x-org-id (the token\'s org governs; the gateway overwrites it)', () => {
    const { container } = render(<ApiCatalogPage />);
    expect(container.textContent).not.toMatch(/x-org-id/i);
    expect(container.textContent).toMatch(/Authorization: Bearer <token>/);
  });
});

describe('API catalog — help links', () => {
  it('"API Reference" links open that help topic, not the Help index', () => {
    render(<ApiCatalogPage />);
    const links = screen.getAllByRole('link', { name: /api reference/i });
    expect(links.length).toBe(2);
    for (const a of links) expect(a).toHaveAttribute('href', '/dashboard/help#topic-api-reference');
  });
});
