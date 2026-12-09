// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Print what superseded system plugin versions cost, as JSON, and change
 * nothing. Run from a plugin-service container (it needs the service's database
 * and image-registry settings):
 *
 *   node lib/scripts/measure-superseded.js
 *
 * See services/retention/measure.ts for what each figure means.
 */

import { assertEnvValid } from '@pipeline-builder/api-core';

import { readEveryPluginServiceSetting } from '../read-every-setting.js';
import { measureSuperseded } from '../services/retention/measure.js';

try {
  // A CLI never reaches startServer's environment check: run it here, over
  // every setting the service reads (the shared database and S3 knobs too, not
  // only its own config), so a malformed value refuses the run instead of
  // measuring on its default.
  readEveryPluginServiceSetting();
  assertEnvValid();
  process.stdout.write(`${JSON.stringify(await measureSuperseded(), null, 2)}\n`);
  process.exit(0);
} catch (err) {
  process.stderr.write(`measure-superseded failed: ${(err as Error).message}\n`);
  process.exit(1);
}
