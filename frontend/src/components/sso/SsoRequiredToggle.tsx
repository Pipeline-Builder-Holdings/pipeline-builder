// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { OrgIdpConfigDto } from '@/types';
import { IdpSettingSwitch } from './IdpSettingSwitch';

/** Why "SSO required" can't be switched on yet, or null when it can. */
export function ssoRequiredBlocker(config: OrgIdpConfigDto): string | null {
  if (!config.enabled) return 'Enable the connection first.';
  if (!config.lastTest) return 'Run a successful test connection first.';
  if (!config.lastTest.ok) return 'The last test connection failed — fix it and test again.';
  if (config.lastTest.protocol !== config.protocol) return 'Test the connection on its current protocol first.';
  return null;
}

/**
 * The org policy "SSO required": people in the org's verified domains must sign
 * in through the IdP — their password, passkey and social sign-ins are refused.
 *
 * BREAK-GLASS: organization OWNERS are exempt and always keep their own
 * sign-in methods, so a broken IdP can never lock the organization out of
 * fixing it. Switching ON is only possible once the connection is enabled and a
 * test connection has succeeded against the current settings (enforced by the
 * server too); switching OFF is always possible. Both need the strong step-up
 * every IdP write needs.
 */
export function SsoRequiredToggle({ orgId, config, readOnly, onSaved }: {
  orgId: string;
  config: OrgIdpConfigDto;
  readOnly: boolean;
  onSaved: (config: OrgIdpConfigDto) => void;
}) {
  return (
    <IdpSettingSwitch
      orgId={orgId}
      config={config}
      field="ssoRequired"
      readOnly={readOnly}
      blocker={config.ssoRequired ? null : ssoRequiredBlocker(config)}
      testId="sso-required"
      label="Require single sign-on"
      description={(
        <>
          People whose email is in one of your verified domains must sign in through your identity provider —
          password, passkey and social sign-in are refused for them. <strong>Organization owners are always
          exempt</strong> (the break-glass path): they keep their own sign-in methods in case the identity
          provider is unavailable.
        </>
      )}
      stepUp={(next) => (next
        ? {
          title: 'Require single sign-on?',
          action: 'Require single sign-on for your verified domains',
          details: <p>Members in your verified domains will only be able to sign in through your identity provider. Owners keep their other sign-in methods.</p>,
        }
        : {
          title: 'Stop requiring single sign-on?',
          action: 'Allow other sign-in methods again',
          details: <p>Members will again be able to sign in with a password, passkey or social login.</p>,
        })}
      errorFallback={() => 'Could not change the single sign-on requirement'}
      onSaved={onSaved}
    />
  );
}
