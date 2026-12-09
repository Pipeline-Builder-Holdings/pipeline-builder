// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The account template renderer a self-upgrade runs from the NEW release
 * (bundled into dist/lambda/account-template-render.js, target node20, the
 * base account-stack.json embedded). The upgrade job runs it sandboxed — read
 * access to its own file only, an empty environment — so it needs, and gets,
 * no AWS, no network and no other file:
 *
 *   stdin  {"protocol":1,"parameters":{"ParameterKey":"value",...}}
 *   stdout {"protocol":1,"template":{...}}
 *
 * Any failure: a message on stderr, exit 1.
 */

import { renderAccountTemplate } from './template-options.js';
import base from '../templates/account-stack.json' with { type: 'json' };

async function main(): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array));
  const out = renderAccountTemplate(JSON.parse(Buffer.concat(chunks).toString('utf8')), base as Record<string, any>);
  process.stdout.write(JSON.stringify(out));
}

main().catch((e: unknown) => {
  process.stderr.write(`render failed: ${(e as Error).message}\n`);
  process.exitCode = 1;
});
