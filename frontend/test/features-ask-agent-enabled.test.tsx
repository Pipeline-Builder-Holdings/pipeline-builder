// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `askAgentEnabled` — ASK_AGENT_ENABLED delivered on `GET /config` (one
 * prebuilt image serves every deployment, so it cannot be a build-time
 * variable). True until the deployment answers, so a slow /config never hides
 * the agent; then the server's boolean. `false` = help topics only.
 */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';
import type { AnyFn } from './helpers/mock-fn';
import { render, screen, act } from '@testing-library/react';

const getConfig = jest.fn<AnyFn>();
jest.mock('@/lib/api/session-client', () => ({ __esModule: true, default: { getConfig: (...a: unknown[]) => getConfig(...a) } }));
jest.mock('@/hooks/useAuth', () => require('./helpers/pageMocks').authModule(() => ({ user: null })));
jest.mock('@/hooks/useBillingEnabled', () => ({ useBillingEnabled: () => false }));

import { FeaturesProvider, useFeatures } from '../src/hooks/useFeatures';

function Probe() {
  const { askAgentEnabled } = useFeatures();
  return <p data-testid="probe">{String(askAgentEnabled)}</p>;
}
const config = (askAgentEnabled: boolean) => ({
  success: true,
  data: {
    serviceFeatures: {}, supportAlias: 's@x', supportAliases: ['s@x'], deployTarget: 'local', adminConsolesEnabled: true,
    askAgentEnabled, tierPresets: {}, cli: { npmPackage: 'p', npmUrl: 'u' }, passkeyAutofill: true,
  },
});

beforeEach(() => { jest.clearAllMocks(); });

describe('useFeatures().askAgentEnabled', () => {
  it('is true until /config answers, then false for a help topics only deployment', async () => {
    let resolve!: (v: unknown) => void;
    getConfig.mockImplementation(() => new Promise((r) => { resolve = r; }));
    render(<FeaturesProvider><Probe /></FeaturesProvider>);
    expect(screen.getByTestId('probe')).toHaveTextContent('true');
    await act(async () => { resolve(config(false)); });
    expect(screen.getByTestId('probe')).toHaveTextContent('false');
  });

  it('is true when the deployment offers the agent', async () => {
    getConfig.mockResolvedValue(config(true));
    await act(async () => { render(<FeaturesProvider><Probe /></FeaturesProvider>); });
    expect(screen.getByTestId('probe')).toHaveTextContent('true');
  });
});
