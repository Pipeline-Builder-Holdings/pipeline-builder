// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { OrgIdpConfigDto } from '@/types';
import { IdpSettingSwitch } from './IdpSettingSwitch';

/**
 * Turn the SSO connection on or off (`PATCH /organization/:id/idp` `{ enabled }`,
 * strong step-up). Disabling keeps every setting for a quick switch back; to
 * remove the connection entirely, use Disconnect.
 */
export function SsoEnableToggle({ orgId, config, readOnly, onSaved }: {
  orgId: string;
  config: OrgIdpConfigDto;
  readOnly: boolean;
  onSaved: (config: OrgIdpConfigDto) => void;
}) {
  return (
    <IdpSettingSwitch
      orgId={orgId}
      config={config}
      field="enabled"
      readOnly={readOnly}
      testId="sso-enabled"
      label="Enable single sign-on"
      description={(
        <>
          Offers &ldquo;Continue with single sign-on&rdquo; to people in your verified domains. Other sign-in
          methods keep working unless you also require single sign-on.
        </>
      )}
      stepUp={(next) => ({ action: next ? 'Enable single sign-on for your organization' : 'Disable single sign-on for your organization' })}
      errorFallback={(next) => (next ? 'Could not enable single sign-on' : 'Could not disable single sign-on')}
      onSaved={onSaved}
    />
  );
}
