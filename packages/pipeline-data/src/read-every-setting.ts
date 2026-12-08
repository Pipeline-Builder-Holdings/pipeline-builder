// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { readConfigTree } from '@pipeline-builder/api-core';

import { pipelineDataConfig } from './config.js';
import { connectionRetrySettings, poolSettings } from './database/postgres-connection.js';
import { readPoolSettings } from './database/read-connection.js';

/**
 * Read every pipeline-data knob once, now. Most are getters read per call (each
 * scheduler build, rollup pass, lag sample, transaction, pool), so a bad value
 * would otherwise be recorded only after the service's start-up
 * `assertEnvValid` (a warning and the fallback). Each service that uses
 * pipeline-data calls this from its own read-all, before `runServer`.
 *
 * `database.password` is left out: it is a requirement, not a tunable, and the
 * connection reports it. The strict getters (TLS, RLS mode, statement timeout)
 * throw here on a bad value, which refuses the boot the same way.
 */
export function readEveryPipelineDataSetting(): void {
  const { database, ...rest } = pipelineDataConfig;
  readConfigTree(rest);
  for (const key of Object.keys(database) as (keyof typeof database)[]) {
    if (key !== 'password') void database[key];
  }
  poolSettings();
  connectionRetrySettings();
  readPoolSettings();
}
