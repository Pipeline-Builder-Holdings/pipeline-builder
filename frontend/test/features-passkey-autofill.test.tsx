// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * `passkeyAutofill` — the runtime kill switch for the sign-in page's
 * conditional-UI passkey request (WEBAUTHN_AUTOFILL_ENABLED), delivered on
 * `GET /config` like every other server-provided setting (one prebuilt image
 * serves every deployment, so it cannot be a build-time variable).
 *
 * `undefined` until the deployment has answered — the page must not arm a
 * request it may be about to be told not to — then the server's value. A
 * config that cannot be read fails SOFT (on): the switch is for turning a
 * broken browser release off, not a reason to lose autofill in an outage.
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
  const { passkeyAutofill } = useFeatures();
  return <p data-testid="probe">{String(passkeyAutofill)}</p>;
}
const config = (passkeyAutofill: boolean) => ({
  success: true,
  data: {
    serviceFeatures: {}, supportAlias: 's@x', supportAliases: ['s@x'], deployTarget: 'local', adminConsolesEnabled: true,
    askUiMode: 'ask-agent', tierPresets: {}, cli: { npmPackage: 'p', npmUrl: 'u' }, passkeyAutofill,
  },
});

beforeEach(() => { jest.clearAllMocks(); });

describe('useFeatures().passkeyAutofill', () => {
  it('is unknown until /config answers, then the server\'s value', async () => {
    let resolve!: (v: unknown) => void;
    getConfig.mockImplementation(() => new Promise((r) => { resolve = r; }));
    render(<FeaturesProvider><Probe /></FeaturesProvider>);
    expect(screen.getByTestId('probe')).toHaveTextContent('undefined');
    await act(async () => { resolve(config(false)); });
    expect(screen.getByTestId('probe')).toHaveTextContent('false');
  });

  it('is on when the deployment says so', async () => {
    getConfig.mockResolvedValue(config(true));
    await act(async () => { render(<FeaturesProvider><Probe /></FeaturesProvider>); });
    expect(screen.getByTestId('probe')).toHaveTextContent('true');
  });

  it('fails soft (on) when /config cannot be read', async () => {
    jest.useFakeTimers();
    try {
      getConfig.mockRejectedValue(new Error('502'));
      await act(async () => { render(<FeaturesProvider><Probe /></FeaturesProvider>); });
      expect(screen.getByTestId('probe')).toHaveTextContent('true');
    } finally {
      jest.useRealTimers();
    }
  });

  it('is on outside the provider (pages that never ask the deployment)', () => {
    render(<Probe />);
    expect(screen.getByTestId('probe')).toHaveTextContent('true');
  });
});
