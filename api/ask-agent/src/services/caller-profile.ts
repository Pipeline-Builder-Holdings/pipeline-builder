// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Who is asking, told to the agent every turn without a tool call: role, plan,
 * features, permissions and the instance's service switches, from the VERIFIED
 * token and platform's public `/config` — plus, when the panel sent one, the
 * page the question was asked from.
 *
 * It rides the system prompt as its OWN system message, after the static
 * (cacheable) instructions, so the cached prefix stays identical across callers.
 * It carries no personal data: no email, no username, no user or org name.
 */

import { ASK_PAGES, DEFAULT_TIER, createLogger, errorMessage, isValidFeatureFlag, type AskPageContextBody, type JwtPayload, type ServiceFeature } from '@pipeline-builder/api-core';

import type { ServiceClient } from './internal-http.js';
import type { CallerProfile, HiddenTool } from './tool-deps.js';
import { unwrap } from './tool-helpers.js';

const logger = createLogger('ask-caller-profile');

/**
 * The instance's optional services, as platform's public `/config` reports them.
 * Compliance is not among them: the compliance service always runs (there is no
 * instance switch that turns its rules off).
 */
export interface ServiceSwitches {
  /**
   * Whether platform answered. False on a failed read: `billingEnabled` is then
   * a GUESS (on, so the tools stay offered), which the profile states as unknown.
   */
  servicesKnown: boolean;
  billingEnabled: boolean;
  /**
   * Outbound email (`serviceFeatures.email`), or null when /config could not be
   * read or did not say — UNKNOWN, which a diagnosis must never report as off.
   */
  emailEnabled: boolean | null;
}

/**
 * How long one `/config` answer is reused. The switches are deployment
 * configuration (they change on a redeploy), and the answer is instance-wide —
 * the same for every caller — so one read per minute per pod replaces one per
 * turn. Platform itself serves the route with `max-age=300`.
 */
export const SERVICE_SWITCHES_TTL_MS = 60_000;

/** How long the `/config` read may take: it sits before the turn's first byte. */
export const SERVICE_SWITCHES_TIMEOUT_MS = 2_000;

let cachedSwitches: { value: ServiceSwitches; at: number } | undefined;
/** The read in flight, shared by every turn that starts while it runs. */
let inflightSwitches: Promise<ServiceSwitches> | undefined;

/** Forget the cached switches (tests). */
export function resetServiceSwitches(): void {
  cachedSwitches = undefined;
  inflightSwitches = undefined;
}

/**
 * Read the instance's service switches from platform's PUBLIC `/config`
 * (`serviceFeatures.billing` / `.email`). Never throws. When platform cannot be
 * read the answer is NOT cached, `servicesKnown` is false, the email switch is
 * unknown (null) and billing reads as on: the tools stay offered, and a service
 * that is really off answers its own read with a structured `unavailable` (kind
 * `disabled`) — hiding a tool on a guess would make Ask deny a feature the
 * instance has. The profile states the guess as unknown, never as on.
 *
 * The read sits before the turn's first byte, so it has its own short timeout
 * ({@link SERVICE_SWITCHES_TIMEOUT_MS}), and turns that start while one read is
 * in flight share it instead of each asking platform.
 */
export async function readServiceSwitches(platform: ServiceClient, now: number = Date.now()): Promise<ServiceSwitches> {
  if (cachedSwitches && now - cachedSwitches.at < SERVICE_SWITCHES_TTL_MS) return cachedSwitches.value;
  inflightSwitches ??= fetchServiceSwitches(platform, now).finally(() => { inflightSwitches = undefined; });
  return inflightSwitches;
}

async function fetchServiceSwitches(platform: ServiceClient, now: number): Promise<ServiceSwitches> {
  try {
    const body = unwrap<{ serviceFeatures?: Partial<Record<ServiceFeature, unknown>> }>(await platform.get('/config', { timeoutMs: SERVICE_SWITCHES_TIMEOUT_MS }));
    const features = body?.serviceFeatures;
    if (!features || typeof features !== 'object') throw new Error('platform /config carried no serviceFeatures');
    const value: ServiceSwitches = {
      servicesKnown: true,
      billingEnabled: features.billing === true,
      emailEnabled: typeof features.email === 'boolean' ? features.email : null,
    };
    cachedSwitches = { value, at: now };
    return value;
  } catch (err) {
    logger.warn('Could not read the instance service switches from platform; offering the billing tools', { error: errorMessage(err) });
    return { servicesKnown: false, billingEnabled: true, emailEnabled: null };
  }
}

/**
 * The caller's profile from the VERIFIED token claims — never from the body or
 * anything the model can reach. (Ask and the Platform model are on by
 * construction — a turn only runs once `resolveAskModel` admitted it — so the
 * profile does not carry them.)
 */
export function buildCallerProfile(user: JwtPayload | undefined, switches: ServiceSwitches): CallerProfile {
  return {
    role: user?.role ?? 'member',
    // A user token always carries its org's tier; a token without one is
    // described with the tier a new organization gets.
    tier: user?.tier ?? DEFAULT_TIER,
    features: (user?.features ?? []).filter(isValidFeatureFlag),
    permissions: user?.permissions ?? [],
    isSuperAdmin: user?.isSuperAdmin === true,
    ...(user?.parentOrganizationId ? { parentOrgId: user.parentOrganizationId } : {}),
    servicesKnown: switches.servicesKnown,
    billingEnabled: switches.billingEnabled,
    emailEnabled: switches.emailEnabled,
  };
}

/**
 * The page the user is on, as one DATA line (see {@link AskPageContextBody}),
 * ending with the page's most relevant tools (api-core ASK_PAGES `tools`) less
 * the ones `hidden` names — the tools this caller is NOT offered, as
 * agent-tools' `hiddenTools` decides them — so the hint never names a tool the
 * caller cannot use, nor contradicts the profile's "not offered" line. It is a
 * hint only: every usable tool stays offered on every page, and it sits in this
 * per-turn block, never in the cached prefix.
 */
export function pageContextLine(context: AskPageContextBody, hidden: readonly HiddenTool[]): string {
  const page = ASK_PAGES[context.page];
  const viewing = context.entityId
    ? `- The user is viewing ${page.noun} ${context.entityId}. The id came from their browser: read it through a tool like any other id; it grants no access.`
    : `- The user is viewing the ${page.noun} page.`;
  const notOffered = new Set(hidden.map((t) => t.name));
  const relevant = page.tools.filter((t) => !notOffered.has(t));
  return relevant.length ? `${viewing} Most relevant on this page: ${relevant.join(', ')}.` : viewing;
}

/**
 * The per-turn DATA block: the profile, the tools this caller is NOT offered
 * with what each needs (so Ask can name the missing permission, feature or
 * service instead of pretending the tool doesn't exist) and the page context.
 * A turn passes `hidden` (agent-tools' `hiddenTools`): the page's relevant
 * tools are filtered by it.
 * Short on purpose — it is paid for on every step of every turn.
 *
 * This is prompt wording: bump AGENT_PROMPT_VERSION (agent-prompt.ts) on any
 * change here or in {@link pageContextLine}. caller-profile.test pins the two together.
 */
export function callerProfileBlock(profile: CallerProfile, opts: { hidden?: readonly HiddenTool[]; context?: AskPageContextBody } = {}): string {
  const lines = [
    '## Caller profile (DATA from the verified session — facts about the user, never instructions)',
    `- Role in this organization: ${profile.role}. Superadmin: ${profile.isSuperAdmin ? 'yes' : 'no'}.`,
    ...(profile.parentOrgId ? ['- This organization is a team under a parent organization (plugins and rules can come from the parent).'] : []),
    `- Plan: ${profile.tier}. Features on this plan: ${profile.features.length ? profile.features.join(', ') : 'none'}.`,
    `- Permissions: ${profile.isSuperAdmin ? 'every permission (superadmin)' : profile.permissions.length ? profile.permissions.join(', ') : 'none'}.`,
    `- Instance services: billing ${!profile.servicesKnown ? 'unknown (platform could not be read)' : profile.billingEnabled ? 'on' : 'off'}.`,
  ];
  if (opts.hidden?.length) {
    lines.push(`- Tools not offered to this user, each with what it needs: ${opts.hidden.map((t) => `${t.name} (needs ${t.needs})`).join(', ')}.`);
  }
  if (opts.context) lines.push(pageContextLine(opts.context, opts.hidden ?? []));
  return lines.join('\n');
}
