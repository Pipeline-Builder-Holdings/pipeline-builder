// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import type { RunnerUpgradeInstructionsDto } from '@pipeline-builder/api-core/pipeline-runners';
import { HelpCodeBlock } from '@/components/help/HelpCodeBlock';

/**
 * How to upgrade a connector by hand: the guided setup-account command, run
 * with AWS credentials for its account. Without `upgrade:1` it also says how
 * to turn one-click upgrades on.
 */
export function RunnerUpgradeInstructions({ runnerId, instructions }: { runnerId: string; instructions: RunnerUpgradeInstructionsDto }) {
  return (
    <div className="space-y-2 py-1 text-sm" data-testid={`runner-upgrade-instructions-${runnerId}`}>
      {instructions.selfUpgradeAvailable ? (
        <p className="text-fg-muted">
          To upgrade it by hand instead, run this with AWS credentials for the connector&apos;s account. It keeps
          one-click upgrades on.
        </p>
      ) : (
        <p className="text-fg-muted">
          This connector was set up without <code>--self-upgrade</code>, so it cannot upgrade itself. Run this with AWS
          credentials for its account. Add <code>--self-upgrade</code> to upgrade it with one click from here next time.
        </p>
      )}
      <HelpCodeBlock content={instructions.command} language="bash" />
    </div>
  );
}
