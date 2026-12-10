// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState } from 'react';
import { RUNNER_LABEL_MAX_LENGTH } from '@pipeline-builder/api-core/pipeline-runners';
import { HelpCodeBlock } from '@/components/help/HelpCodeBlock';
import { CopyableId } from '@/components/ui/CopyableId';
import { FormField } from '@/components/ui/FormField';
import { Input } from '@/components/ui/Input';
import { ONE_RUNNER_PER_ACCOUNT_COPY, asCidr, runnerLabelProblem, setupAccountCommand } from '@/lib/pipeline-runners';
import { DEFAULT_SETUP_REGION, isAwsRegion } from '@/lib/setup-guide';

/** How to install a connector: the one-per-account rule and the CLI command
 *  (with the platform's egress addresses for the API Gateway variant). Each
 *  connector's own JWKS URL is in its details once it is registered. */
export function InstallInstructions({ egressIps }: { egressIps: string[] | null }) {
  const ips = (egressIps ?? []).filter((ip) => typeof ip === 'string' && ip.trim());
  const [region, setRegion] = useState(DEFAULT_SETUP_REGION);
  const [label, setLabel] = useState('');
  const regionValid = isAwsRegion(region);
  // The command is copied into a shell, so only a real region code goes into it;
  // anything else shows the `<region>` placeholder beside the field's error.
  const commandRegion = regionValid ? region : '';
  // Optional (the CLI defaults it); when typed, the CLI's own rule — an invalid one stays out of the command.
  const labelError = label.trim() ? runnerLabelProblem(label) : null;
  const commandLabel = labelError ? '' : label;
  return (
    <div className="space-y-3 rounded-md bg-surface-muted p-3 text-xs" data-testid="runner-install">
      <p className="text-fg-muted">
        With AWS credentials for the account your pipelines deploy to, this deploys the connector stack there and
        registers it with this organization (you confirm it&apos;s you in your browser). Every pipeline run goes
        through a connector, so a pipeline cannot run until its account has one.
      </p>
      <p className="font-medium" data-testid="runner-install-one-per-account">{ONE_RUNNER_PER_ACCOUNT_COPY}</p>
      <div className="flex flex-wrap gap-2">
        <FormField
          label="AWS region"
          error={regionValid ? undefined : `"${region}" is not an AWS region code (for example us-east-1).`}
        >
          <Input value={region} onChange={(e) => setRegion(e.target.value.trim())} className="max-w-[12rem] font-mono" spellCheck={false} />
        </FormField>
        <FormField label="Connector name (optional)" error={labelError ?? undefined}>
          <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={RUNNER_LABEL_MAX_LENGTH} placeholder="Production — US East" />
        </FormField>
      </div>
      <p className="text-fg-muted">
        The platform sends each signed request to the connector&apos;s Function URL. Add{' '}
        <code>--api-gateway --allow-ip &lt;cidr&gt;</code> to put it behind an IP allowlist instead.
      </p>
      <HelpCodeBlock content={setupAccountCommand({ region: commandRegion, label: commandLabel })} language="bash" />
      {ips.length > 0 && (
        <div className="space-y-2" data-testid="runner-egress">
          <div className="text-fg-muted">The platform pushes from these addresses — allow them with the API Gateway variant:</div>
          <CopyableId value={ips.map(asCidr).join(' ')} size="sm" label="Copy the platform egress addresses" />
          <HelpCodeBlock content={setupAccountCommand({ region: commandRegion, label: commandLabel, allowIps: ips })} language="bash" />
        </div>
      )}
      <p className="text-fg-muted">
        The connector verifies every request against this organization&apos;s public signing keys, at a URL built from its own
        connector id — nothing else is configured in your AWS account.
      </p>
    </div>
  );
}
