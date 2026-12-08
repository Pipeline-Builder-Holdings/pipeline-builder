// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * The inverse of accountStackParameters for what buildAccountTemplate needs:
 * a live account stack's parameters → its template options. The self-upgrade
 * job hands the NEW release's renderer (render-entry.ts, bundled into
 * dist/lambda/account-template-render.js) nothing but the stack's parameters,
 * and gets back the template setup-account would deploy for the same install.
 *
 * The render wire format ({@link RENDER_PROTOCOL}): stdin
 * `{"protocol":1,"parameters":{...}}` → stdout `{"protocol":1,"template":{...}}`.
 */

import { SELF_UPGRADE_PROTOCOL } from '@pipeline-builder/api-core/pipeline-runners';
import { DEFAULT_WAF_RATE_LIMIT, buildAccountTemplate, type AccountTemplateOptions } from '../utils/account-template.js';

/** The renderer's stdin/stdout protocol: the self-upgrade protocol. */
export const RENDER_PROTOCOL = SELF_UPGRADE_PROTOCOL;

/**
 * account-stack.json's AllowedIps default: a deny-all placeholder that stands
 * for "no --allow-ip" (setup-account omits the parameter then, and
 * DescribeStacks reports the default back).
 */
export const ALLOWED_IPS_PLACEHOLDER = '255.255.255.255/32';

const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

/** The template options of a stack with these parameters (ParameterKey → ParameterValue). */
export function templateOptionsFromParameters(params: Readonly<Record<string, string>>): AccountTemplateOptions {
  const regions = list(params.AllowedRegions);
  if (regions.length === 0) throw new Error('the stack has no AllowedRegions parameter');
  const rawPrefixes = params.AllowedPipelinePrefixes?.trim();
  if (!rawPrefixes) throw new Error('the stack has no AllowedPipelinePrefixes parameter');
  const prefixes = rawPrefixes === '*' ? ['*'] : list(rawPrefixes);
  const apiGateway = params.EntryPoint === 'api-gateway';
  // The boundary is created, so the render refuses an allowlist it cannot fit.
  const selfUpgrade = params.EnableSelfUpgrade === 'true' ? { selfUpgrade: true } : {};
  if (!apiGateway) return { regions, prefixes, apiGateway: false, ...selfUpgrade };
  const ips = list(params.AllowedIps);
  const rate = Number(params.WafRateLimit);
  return {
    regions,
    prefixes,
    ...selfUpgrade,
    apiGateway: true,
    allowIps: ips.length === 1 && ips[0] === ALLOWED_IPS_PLACEHOLDER ? [] : ips,
    waf: params.EnableWaf !== 'false',
    wafRateLimit: Number.isInteger(rate) && rate > 0 ? rate : DEFAULT_WAF_RATE_LIMIT,
  };
}

export interface RenderOutput {
  protocol: typeof RENDER_PROTOCOL;
  template: Record<string, unknown>;
}

/** One render request (the renderer's parsed stdin) → its answer. Throws on a malformed request. */
export function renderAccountTemplate(input: unknown, base: Record<string, any>): RenderOutput {
  if (!input || typeof input !== 'object') throw new Error('render input must be an object');
  const { protocol, parameters } = input as { protocol?: unknown; parameters?: unknown };
  if (protocol !== RENDER_PROTOCOL) throw new Error(`render protocol ${String(protocol)} is not ${RENDER_PROTOCOL}`);
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)
    || !Object.values(parameters).every((v) => typeof v === 'string')) {
    throw new Error('render parameters must be a string map');
  }
  return { protocol: RENDER_PROTOCOL, template: buildAccountTemplate(templateOptionsFromParameters(parameters as Record<string, string>), base) };
}
