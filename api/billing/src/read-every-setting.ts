// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { readConfigTree } from '@pipeline-builder/api-core';
import { readEveryPipelineDataSetting } from '@pipeline-builder/pipeline-data';

import { getBillingConfig } from './config/billing-config.js';
import { config } from './config.js';

/**
 * Read every billing setting once, now: the service config with its tunables
 * (several are getters read per request or per pass), the plan / bundle / combo
 * catalog (loaded on first use, in `onBeforeStart` at the earliest, which is
 * after the env check) and pipeline-data's knobs. A bad value of any of them is
 * then recorded before runServer's `assertEnvValid` and refuses the boot,
 * rather than warning on first use. (api-core's and api-server's own knobs are
 * read by startServer itself.)
 */
export function readEveryBillingSetting(): void {
  readConfigTree(config);
  getBillingConfig();
  readEveryPipelineDataSetting();
}
