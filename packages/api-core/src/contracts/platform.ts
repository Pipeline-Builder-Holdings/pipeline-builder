// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

/**
 * Internal endpoints SERVED BY platform.
 *
 *  - `/internal/notify-email` (+ `/status`) — the email relay: five body legs
 *    (tenant, report, quota notice, offer notice, ecosystem notice), told apart
 *    by the BODY ({@link notifyEmailLegOf}), each checking its own caller.
 *  - `/internal/ecosystem/*` — Verified-publisher facts and approver counts (plugin).
 *  - `/internal/offers/seat-activity/:orgId` — the offers value signal (billing).
 *  - `/internal/reporting/*` — identity facts and access posture (reporting).
 *  - `/internal/support/entitlement/:orgId` — support entitlement (message).
 *  - `/internal/ai/*` — an org's AI switch, providers and decrypted key.
 *  - `/internal/kms-config/:orgId` — an org's per-org KMS config (pipeline's
 *    runner-signing-key encryption).
 *  - `/internal/approvals/:orgId/context` — seat and team counts behind the
 *    sole-member approval rule (pipeline's scan-step exemptions).
 *  - `/internal/ops/*` — the identity facts ops-center needs (an org's
 *    account root for feature quotas, and the audit-activity aggregations its
 *    dashboards render over platform's Mongo audit trail).
 *
 * Request schemas carry the server's own 400 messages, so a route that
 * validates with them answers exactly as it did when it hand-parsed. Response
 * schemas carry the NORMALIZATION each client already applied (non-string list
 * entries dropped, absent optional counts defaulted) so a client that parses
 * through the contract reads exactly what it read before.
 */

import { z } from 'zod';
import { defineInternalEndpoint } from './define.js';
import { isAIKeyProviderId } from '../types/ai-catalog.js';
import { parseEcosystemNotifyRequest, type EcosystemNotifyRequest } from '../types/ecosystem-notifications.js';
import { parseQueryString } from '../utils/params.js';

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

/** Organization ids are 24-hex ObjectIds. */
const ORG_ID = /^[a-f0-9]{24}$/i;
/** Platform user ids. */
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const ORG_ID_MESSAGE = 'orgId must be an organization id';

/** `:orgId`, a 24-hex ObjectId, lowercased. */
const orgIdParam = z.string({ error: ORG_ID_MESSAGE }).regex(ORG_ID, ORG_ID_MESSAGE).transform((s) => s.toLowerCase());

/** A list of strings, non-strings dropped; anything but an array reads as `[]`. */
const stringList = z.unknown().optional().transform((v): string[] => (
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
));

/** A non-negative finite count, or a parse failure. */
const count = z.number().finite().nonnegative();

/**
 * An org's per-org KMS config (api-core's `PerOrgKmsConfig`): the CMK id and the
 * KMS-wrapped master. ONE schema for `orgKmsConfig`'s answer and the pipeline
 * re-encrypt job's `previousKmsConfig`, so the two cannot drift.
 */
export const PerOrgKmsConfigSchema = z.object({ keyId: z.string().min(1), ciphertextBase64: z.string().min(1) });

/** System-org member service token; the caller is authorized by its key-bound name. */
const SERVICE_TOKEN = 'Service token (system-org member); the caller is authorized by its key-bound service name.';
/** A service token SCOPED to the path org: its `orgId` claim must equal `:orgId`, else 403. */
const ORG_SCOPED_TOKEN = 'Service token SCOPED to the path org (`orgId` claim must equal :orgId, else 403).';

// ---------------------------------------------------------------------------
// /internal/notify-email
// ---------------------------------------------------------------------------

const required = () => z.string({ message: 'is required' }).min(1, 'is required');

/**
 * ONE email address: `local@domain`, with no whitespace, second `@`, or any of
 * the characters a mail transport reads as an address-LIST or display-name form
 * (`,` `;` `<` `>` `"`). The alert and report legs promise one message to one
 * address; a bare string there let `"a@x.com, b@y.com"` fan out to several
 * recipients — on the report leg, disclosing them to one another.
 *
 * The platform's RELAXED rule otherwise (platform `utils/email-address.ts`): a
 * dotted TLD is NOT required, so an intranet address such as the shipped
 * default `admin@internal` stays valid. That is why this is not `z.email()`,
 * which would refuse addresses the platform registers and ops-center accepts
 * as alert destinations. Exported so a caller validates its own intake by the
 * SAME rule the relay enforces.
 */
export const SINGLE_EMAIL_ADDRESS_PATTERN = /^[^\s@,;<>"]+@[^\s@,;<>"]+$/;

/** True when `value` is one address by {@link SINGLE_EMAIL_ADDRESS_PATTERN}. */
export function isSingleEmailAddress(value: string): boolean {
  return SINGLE_EMAIL_ADDRESS_PATTERN.test(value);
}

/** A link platform puts in a mail: an absolute http(s) URL of at most 2048 characters. */
const httpUrl = () => z.string().max(2048).url().refine((u) => /^https?:\/\//.test(u), 'must be an http(s) URL');

const singleEmailAddress = () => z.string().max(320).regex(SINGLE_EMAIL_ADDRESS_PATTERN, 'must be a single email address');

/** Tenant leg (`compliance`, `reporting`): email an org's users. */
export const notifyEmailSchema = z.object({
  orgId: required(),
  subject: required(),
  text: required(),
  /** Specific recipients; non-strings are dropped, absent means the org's admins. */
  targetUsers: z.unknown().optional().transform((v) => (Array.isArray(v) ? v.filter((u): u is string => typeof u === 'string') : null)),
});

/** Quota leg (`quota` only): a threshold notice to the org's admins + billing contacts. */
export const notifyQuotaEmailSchema = z.object({
  quotaNotice: z.literal(true),
  orgId: required(),
  subject: required(),
  text: required(),
});

/** Offer leg (`billing` only): an expansion offer to the same people as a quota notice. */
export const notifyOfferEmailSchema = z.object({
  offerNotice: z.literal(true),
  orgId: required(),
  subject: required(),
  text: required(),
  /**
   * The one-click unsubscribe endpoint (RFC 8058) for this mail, minted by
   * billing. Platform sets `List-Unsubscribe` / `List-Unsubscribe-Post` from
   * it. Absent when billing has no public URL to point at.
   */
  unsubscribeUrl: httpUrl().optional(),
});

/**
 * Alert leg (`ops-center` only): one org alert destination of channel
 * `email`, i.e. ONE address an org admin configured (not a member lookup).
 */
export const notifyAlertEmailSchema = z.object({
  alertEmail: z.literal(true),
  orgId: required(),
  to: singleEmailAddress(),
  subject: required(),
  text: required(),
});

/**
 * Alert-destination VERIFICATION leg (`ops-center` only): one confirmation
 * mail to the address an org admin just configured as an `email` alert
 * destination. Platform writes the subject and text itself, so this leg can
 * carry nothing but a link: an unverified address can never be sent alert
 * content, nor any text the caller chose.
 */
export const notifyAlertVerifyEmailSchema = z.object({
  alertVerify: z.literal(true),
  orgId: required(),
  to: singleEmailAddress(),
  verifyUrl: httpUrl(),
}).strict();

/** Report recipients per send — the ceiling on a compromised reporting token. */
export const REPORT_EMAIL_MAX_RECIPIENTS = 50;

/** Report leg (`reporting` only): one message per verified address. */
export const notifyReportEmailSchema = z.object({
  orgId: required(),
  subject: required(),
  text: required(),
  html: z.string().optional(),
  reportRecipients: z.array(z.object({
    email: singleEmailAddress(),
    unsubscribeUrl: z.string().max(2048).optional(),
  })).min(1, 'is required').max(REPORT_EMAIL_MAX_RECIPIENTS),
});

/**
 * The keyed relay legs, in the relay's dispatch order: a body is for the first
 * leg whose marker key it carries (`recipients` is an ecosystem notice's RULES).
 */
const KEYED_NOTIFY_EMAIL_LEGS = [
  ['reportRecipients', 'report'],
  ['quotaNotice', 'quota'],
  ['offerNotice', 'offer'],
  ['alertEmail', 'alert'],
  ['alertVerify', 'alertVerify'],
  ['recipients', 'ecosystem'],
] as const;

/** Which relay leg a notify-email body is for: a keyed leg, else `tenant`. */
export type NotifyEmailLeg = (typeof KEYED_NOTIFY_EMAIL_LEGS)[number][1] | 'tenant';

/** The relay leg a body is for, decided by its keys exactly as the relay dispatches ({@link KEYED_NOTIFY_EMAIL_LEGS}). */
export function notifyEmailLegOf(raw: unknown): NotifyEmailLeg {
  if (raw && typeof raw === 'object') {
    for (const [marker, leg] of KEYED_NOTIFY_EMAIL_LEGS) if (marker in raw) return leg;
  }
  return 'tenant';
}

/** The parsed body of one notify-email send, whichever leg. */
export type NotifyEmailBody =
  | z.output<typeof notifyEmailSchema>
  | z.output<typeof notifyQuotaEmailSchema>
  | z.output<typeof notifyOfferEmailSchema>
  | z.output<typeof notifyReportEmailSchema>
  | z.output<typeof notifyAlertEmailSchema>
  | z.output<typeof notifyAlertVerifyEmailSchema>
  | EcosystemNotifyRequest;

/** Each schema-validated leg's body schema (the ecosystem leg has its own parser). */
const NOTIFY_EMAIL_LEG_SCHEMAS = {
  report: notifyReportEmailSchema,
  quota: notifyQuotaEmailSchema,
  offer: notifyOfferEmailSchema,
  alert: notifyAlertEmailSchema,
  alertVerify: notifyAlertVerifyEmailSchema,
  tenant: notifyEmailSchema,
} satisfies Record<Exclude<NotifyEmailLeg, 'ecosystem'>, z.ZodType>;

/** Any leg's body, validated by the leg its keys select (the relay's own dispatch). */
const NotifyEmailBodySchema = z.unknown().transform((raw, ctx): NotifyEmailBody => {
  const leg = notifyEmailLegOf(raw);
  if (leg === 'ecosystem') {
    const parsed = parseEcosystemNotifyRequest(raw);
    if (typeof parsed === 'string') {
      ctx.addIssue({ code: 'custom', message: parsed });
      return z.NEVER;
    }
    return parsed;
  }
  const result = NOTIFY_EMAIL_LEG_SCHEMAS[leg].safeParse(raw);
  if (!result.success) {
    for (const issue of result.error.issues) ctx.addIssue({ code: 'custom', message: issue.message, path: issue.path });
    return z.NEVER;
  }
  return result.data;
});

/**
 * Every leg's reply, in one shape. Each field carries the reading its clients
 * applied: a count that is not a number is absent, a list drops non-strings.
 * `failed` is a list of addresses on the report leg and a count on the
 * ecosystem leg, so it is kept as sent.
 */
const NotifyEmailResponse = z.object({
  ok: z.boolean().optional().catch(undefined),
  recipientCount: z.number().optional().catch(undefined),
  sent: z.unknown().optional().transform((v) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined)),
  failed: z.unknown().optional(),
  inApp: z.number().optional().catch(undefined),
  emailed: z.number().optional().catch(undefined),
  suppressed: z.number().optional().catch(undefined),
  /** alertVerify leg: the address is an active member's, so nothing was sent and it counts as verified. */
  member: z.boolean().optional().catch(undefined),
});

// ---------------------------------------------------------------------------
// /internal/ecosystem/approvers query
// ---------------------------------------------------------------------------

/** The only permissions an ecosystem decision can require. */
export const ECOSYSTEM_DECISION_PERMISSIONS = ['plugins:moderate', 'publishers:verify'] as const;
const LIST_MESSAGE = 'excludeOrgIds / excludeUserIds must be comma-separated ids (at most 20)';

/**
 * A comma-separated id list: de-duplicated, normalized, at most 20, each valid.
 * Yields the normalized list RE-JOINED with commas (so the parsed query is
 * itself a valid query), `''` for none; split it with {@link splitIdList}.
 */
function idList(valid: RegExp, normalize: (s: string) => string = (s) => s) {
  return z.unknown().optional().transform((raw, ctx): string => {
    if (raw === undefined || raw === '') return '';
    if (typeof raw !== 'string') {
      ctx.addIssue({ code: 'custom', message: LIST_MESSAGE });
      return z.NEVER;
    }
    const items = [...new Set(raw.split(',').map((s) => normalize(s.trim())).filter(Boolean))];
    if (items.length > 20 || items.some((s) => !valid.test(s))) {
      ctx.addIssue({ code: 'custom', message: LIST_MESSAGE });
      return z.NEVER;
    }
    return items.join(',');
  });
}

/** A parsed `idList` value as its ids. */
export function splitIdList(joined: string): string[] {
  return joined ? joined.split(',') : [];
}

// ---------------------------------------------------------------------------
// /internal/offers/seat-activity window
// ---------------------------------------------------------------------------

/** Default seat-activity window, in days — a billing period is the unit that matters. */
const DEFAULT_WINDOW_DAYS = 30;
/** Bounded so a caller cannot ask for an unbounded scan of history. */
const MAX_WINDOW_DAYS = 365;

// ---------------------------------------------------------------------------
// /internal/reporting
// ---------------------------------------------------------------------------

/** Deliberately loose — the address is only ever compared, never delivered to. */
const EMAIL = /^[^\s@]+@[^\s@]{1,253}$/;
const EMAIL_MESSAGE = 'email must be an email address';

/** `from` / `to` ISO timestamps → a window, with the route's two messages. */
const PostureWindow = z.object({
  from: z.unknown().optional(),
  to: z.unknown().optional(),
}).transform((q, ctx): { from: Date; to: Date } => {
  const from = new Date(String(q.from ?? ''));
  const to = new Date(String(q.to ?? ''));
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    ctx.addIssue({ code: 'custom', message: 'from and to must both be ISO timestamps' });
    return z.NEVER;
  }
  if (from.getTime() >= to.getTime()) {
    ctx.addIssue({ code: 'custom', message: 'from must be before to' });
    return z.NEVER;
  }
  return { from, to };
});

/** reporting's posture reader: a count, coerced and floored at 0. */
const postureCount = z.unknown().optional().transform((v): number => {
  const n = typeof v === 'number' ? v : Number(v ?? 0);
  return Number.isFinite(n) && n >= 0 ? n : 0;
});

// ---------------------------------------------------------------------------
// /internal/support/entitlement
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// /internal/ai
// ---------------------------------------------------------------------------

const AI_ORG_ID = /^(?:[a-f0-9]{24}|system)$/i;
const AI_AUTH = ORG_SCOPED_TOKEN;

// ---------------------------------------------------------------------------
// /internal/ops (ops-center)
// ---------------------------------------------------------------------------

/** The named aggregations over platform's audit trail an ops dashboard can render. */
export const AUDIT_ACTIVITY_QUERIES = ['events_by_action', 'top_actors_24h', 'recent_events'] as const;
export type AuditActivityQuery = typeof AUDIT_ACTIVITY_QUERIES[number];
/** The range presets the observability surface understands. */
export const AUDIT_ACTIVITY_RANGES = ['1h', '6h', '24h'] as const;
export type AuditActivityRange = typeof AUDIT_ACTIVITY_RANGES[number];
/** Ceiling on `liveOrgIds` per call (the log view's tenant cap is far below it). */
export const LIVE_ORG_IDS_MAX = 1000;
/** Ceiling on `recent_events` rows per call. */
export const AUDIT_ACTIVITY_MAX_LIMIT = 500;

const auditSeries = z.object({
  labels: z.record(z.string(), z.string()),
  values: z.array(z.object({ time: z.number(), value: z.string() })),
});

/** What an audit-activity query returns: a Prometheus-shaped matrix, or a stream of rows. */
export const AuditActivityResult = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('matrix'), series: z.array(auditSeries), step: z.string() }),
  z.object({
    kind: z.literal('stream'),
    entries: z.array(z.object({ time: z.number(), line: z.string(), labels: z.record(z.string(), z.string()) })),
  }),
]);
export type AuditActivityResultData = z.output<typeof AuditActivityResult>;

const OPS_AUTH = 'Service token from ops-center (system-org member); the caller is authorized by its key-bound service name.';

// ---------------------------------------------------------------------------
// The contracts
// ---------------------------------------------------------------------------

export const PLATFORM_INTERNAL = {
  /**
   * The email relay. One body per leg ({@link notifyEmailLegOf}); each leg
   * refuses a caller other than its own with 403, and the tenant/report/quota/
   * offer legs are tenant-bound to the token's org.
   */
  notifyEmail: defineInternalEndpoint({
    id: 'platform.notifyEmail',
    service: 'platform',
    method: 'POST',
    path: '/internal/notify-email',
    callers: ['billing', 'compliance', 'ops-center', 'plugin', 'quota', 'reporting'],
    auth: 'Service token scoped to the org the mail is for (tenant/report/quota/offer/alert legs); system-org for an ecosystem notice (plugin only).',
    params: z.object({}),
    body: NotifyEmailBodySchema,
    response: NotifyEmailResponse,
  }),
  /** Whether this instance can send email at all (EMAIL_ENABLED). */
  notifyEmailStatus: defineInternalEndpoint({
    id: 'platform.notifyEmailStatus',
    service: 'platform',
    method: 'GET',
    path: '/internal/notify-email/status',
    callers: ['ask-agent', 'ops-center', 'plugin', 'reporting'],
    auth: SERVICE_TOKEN,
    params: z.object({}),
    response: z.object({ enabled: z.boolean() }),
  }),
  /** The Verified-publisher application's platform-held facts about an org. */
  publisherEligibility: defineInternalEndpoint({
    id: 'platform.publisherEligibility',
    service: 'platform',
    method: 'GET',
    path: '/internal/ecosystem/publisher-eligibility/:orgId',
    callers: ['plugin'],
    auth: SERVICE_TOKEN,
    params: z.object({ orgId: orgIdParam }),
    response: z.object({
      verifiedDomains: z.array(z.unknown()).transform((v) => v.filter((x): x is string => typeof x === 'string')),
      owners: count,
      ownersWithMfa: count,
    }),
  }),
  /** How many people could decide an ecosystem request (counts, never identities). */
  ecosystemApprovers: defineInternalEndpoint({
    id: 'platform.ecosystemApprovers',
    service: 'platform',
    method: 'GET',
    path: '/internal/ecosystem/approvers',
    callers: ['plugin'],
    auth: SERVICE_TOKEN,
    params: z.object({}),
    query: z.object({
      permission: z.unknown().refine(
        (v): v is typeof ECOSYSTEM_DECISION_PERMISSIONS[number] => typeof v === 'string' && (ECOSYSTEM_DECISION_PERMISSIONS as readonly string[]).includes(v),
        `permission must be one of: ${ECOSYSTEM_DECISION_PERMISSIONS.join(', ')}`,
      ).transform((v) => v as typeof ECOSYSTEM_DECISION_PERMISSIONS[number]),
      excludeOrgIds: idList(ORG_ID, (s) => s.toLowerCase()),
      excludeUserIds: idList(USER_ID),
    }),
    response: z.object({ holders: count, eligible: count, superadmins: count }),
  }),
  /** Seats held against members who actually used them, over a window (never 400s). */
  offerSeatActivity: defineInternalEndpoint({
    id: 'platform.offerSeatActivity',
    service: 'platform',
    method: 'GET',
    path: '/internal/offers/seat-activity/:orgId',
    callers: ['billing'],
    auth: ORG_SCOPED_TOKEN,
    params: z.object({ orgId: orgIdParam }),
    query: z.object({
      windowDays: z.unknown().optional().transform((v): number => {
        const requested = Number(parseQueryString(v) ?? DEFAULT_WINDOW_DAYS);
        return Number.isFinite(requested) ? Math.min(MAX_WINDOW_DAYS, Math.max(1, Math.trunc(requested))) : DEFAULT_WINDOW_DAYS;
      }),
    }),
    response: z.object({
      seatActivity: z.object({
        orgId: z.string(),
        windowDays: z.number(),
        seatsHeld: z.number(),
        activeMembers: z.number(),
        /** Joined inside the window and not yet active in it — counted apart
         *  so a just-added member does not read as a disengaging seat. */
        newMembers: z.number(),
      }),
    }),
  }),
  /** May this user still run reports here, and what does the account hold? */
  reportAuthority: defineInternalEndpoint({
    id: 'platform.reportAuthority',
    service: 'platform',
    method: 'GET',
    path: '/internal/reporting/report-authority/:orgId/:userId',
    callers: ['reporting'],
    auth: SERVICE_TOKEN,
    params: z.object({
      orgId: orgIdParam,
      userId: z.string({ error: 'userId must be a user id' }).regex(USER_ID, 'userId must be a user id'),
    }),
    response: z.object({
      active: z.boolean(),
      permissions: stringList,
      features: stringList,
      tier: z.unknown().optional().transform((v) => (typeof v === 'string' ? v : undefined)),
    }),
  }),
  /**
   * Does the org still hold the reporting entitlement (`stakeholder_reports`),
   * judged through ANY active owner/admin of it? For a shared report link whose
   * owner has left the org: the link keeps working while the account still pays
   * for the add-on. A boolean only — never which admin, a role or a feature list.
   */
  reportOrgEntitlement: defineInternalEndpoint({
    id: 'platform.reportOrgEntitlement',
    service: 'platform',
    method: 'GET',
    path: '/internal/reporting/org-entitlement/:orgId',
    callers: ['reporting'],
    auth: ORG_SCOPED_TOKEN,
    params: z.object({ orgId: orgIdParam }),
    response: z.object({
      entitled: z.boolean(),
    }),
  }),
  /** Is this ONE address an active member of the org? */
  reportRecipientCheck: defineInternalEndpoint({
    id: 'platform.reportRecipientCheck',
    service: 'platform',
    method: 'GET',
    path: '/internal/reporting/recipient-check/:orgId',
    callers: ['reporting'],
    auth: SERVICE_TOKEN,
    params: z.object({ orgId: orgIdParam }),
    query: z.object({
      email: z.unknown().optional()
        .transform((v) => (typeof v === 'string' ? v.trim().toLowerCase() : ''))
        .pipe(z.string().regex(EMAIL, EMAIL_MESSAGE).max(320, EMAIL_MESSAGE)),
    }),
    response: z.object({
      member: z.boolean(),
      userId: z.unknown().optional().transform((v) => (typeof v === 'string' ? v : undefined)),
      displayName: z.unknown().optional().transform((v) => (typeof v === 'string' ? v : undefined)),
    }),
  }),
  /**
   * Who may READ this org's reports: the user ids of its active members whose
   * resolved permissions include `reports:read` (resolved as {@link reportAuthority}
   * resolves them). A published report's in-app notice goes to exactly these people,
   * so publishing never announces a report to members who cannot open it. Ids only —
   * never names or addresses — capped at 500, with `truncated` when more hold it.
   */
  reportReaders: defineInternalEndpoint({
    id: 'platform.reportReaders',
    service: 'platform',
    method: 'GET',
    path: '/internal/reporting/report-readers/:orgId',
    callers: ['reporting'],
    auth: ORG_SCOPED_TOKEN,
    params: z.object({ orgId: orgIdParam }),
    response: z.object({
      userIds: stringList,
      truncated: z.boolean(),
    }),
  }),
  /** Access-posture COUNTS for a report window (never a row, name or id). */
  reportAccessPosture: defineInternalEndpoint({
    id: 'platform.reportAccessPosture',
    service: 'platform',
    method: 'GET',
    path: '/internal/reporting/access-posture/:orgId',
    callers: ['reporting'],
    auth: SERVICE_TOKEN,
    params: z.object({ orgId: orgIdParam }),
    query: PostureWindow,
    response: z.object({
      members: z.number(),
      membersWithMfa: postureCount,
      ssoRequired: z.unknown().optional().transform((v) => v === true),
      serviceAccounts: postureCount,
      activeApiKeys: postureCount,
      permissionChanges: postureCount,
    }),
  }),
  /** An org's support entitlement (platform's `SupportEntitlement`; `-1` = unlimited on the limits). */
  supportEntitlement: defineInternalEndpoint({
    id: 'platform.supportEntitlement',
    service: 'platform',
    method: 'GET',
    path: '/internal/support/entitlement/:orgId',
    callers: ['message'],
    auth: SERVICE_TOKEN,
    params: z.object({ orgId: orgIdParam }),
    response: z.object({
      level: z.string().nullable(),
      premium: z.boolean(),
      premiumLimit: z.number(),
      limit: z.number(),
      used: z.number(),
      ownOrgContacts: z.number(),
      canDesignate: z.boolean(),
      canOpenCase: z.boolean(),
    }),
  }),
  /**
   * The org's AI switch ALONE (the effective one: a team is off when an ancestor
   * turned AI off). For every service that honours the switch, including
   * ask-agent (Ask answers only with the Platform model) and message (its offers
   * sentiment read), which need nothing else and so never learn which providers
   * a tenant holds keys for. 404 for an unknown org.
   */
  orgAISwitch: defineInternalEndpoint({
    id: 'platform.orgAISwitch',
    service: 'platform',
    method: 'GET',
    path: '/internal/ai/switch/:orgId',
    callers: ['ask-agent', 'message', 'pipeline', 'plugin', 'reporting'],
    auth: AI_AUTH,
    params: z.object({
      orgId: z.string({ error: ORG_ID_MESSAGE }).regex(AI_ORG_ID, ORG_ID_MESSAGE).transform((s) => s.toLowerCase()),
    }),
    response: z.object({ aiEnabled: z.boolean() }),
  }),
  /**
   * The org's AI switch and which providers it holds its OWN key for: the
   * services that resolve an org key (generation, report summaries). 404 for an
   * unknown org.
   */
  orgAIAccess: defineInternalEndpoint({
    id: 'platform.orgAIAccess',
    service: 'platform',
    method: 'GET',
    path: '/internal/ai/access/:orgId',
    callers: ['pipeline', 'plugin', 'reporting'],
    auth: AI_AUTH,
    params: z.object({
      orgId: z.string({ error: ORG_ID_MESSAGE }).regex(AI_ORG_ID, ORG_ID_MESSAGE).transform((s) => s.toLowerCase()),
    }),
    response: z.object({ aiEnabled: z.boolean(), providers: stringList }),
  }),
  /**
   * The DECRYPTED org key for one provider (audited on platform, never logged).
   * 400 for a provider that is not a BYOK catalog provider — checked AFTER the
   * org scope (403). `region` is the org's saved region for Amazon Bedrock
   * (`aiProviderRegions`, plaintext beside the key), absent for every other provider.
   */
  orgAIKey: defineInternalEndpoint({
    id: 'platform.orgAIKey',
    service: 'platform',
    method: 'GET',
    path: '/internal/ai/keys/:orgId/:provider',
    callers: ['pipeline', 'plugin', 'reporting'],
    auth: AI_AUTH,
    params: z.object({
      orgId: z.string({ error: ORG_ID_MESSAGE }).regex(AI_ORG_ID, ORG_ID_MESSAGE).transform((s) => s.toLowerCase()),
      provider: z.string().refine(isAIKeyProviderId, 'provider must be a key-based AI provider'),
    }),
    response: z.object({
      provider: z.string().optional(),
      apiKey: z.string().min(1),
      // Validated where it is used: the BYOK Bedrock factory refuses a region the catalog does not offer.
      region: z.string().optional(),
    }),
  }),
  /**
   * An org's per-org KMS config (`Organization.kmsConfig`) — what the pipeline
   * service's `PerOrgKmsResolver` needs to encrypt and decrypt that org's runner
   * signing keys when `SECRET_ENCRYPTION_PER_ORG_KMS=true` (the provider is only
   * wired in platform otherwise). `kmsConfig: null` = the org has none and uses
   * the shared provider. The ciphertext is the KMS-WRAPPED master (useless
   * without `kms:Decrypt`), but it is still never logged. The caller caches it
   * (60 s). 404 for an unknown org only: a soft-deleted org still answers
   * its config during the retention window, matching platform's own resolver,
   * so both services can read the keys wrapped under it until the purge.
   */
  orgKmsConfig: defineInternalEndpoint({
    id: 'platform.orgKmsConfig',
    service: 'platform',
    method: 'GET',
    path: '/internal/kms-config/:orgId',
    callers: ['pipeline'],
    auth: SERVICE_TOKEN,
    params: z.object({ orgId: orgIdParam }),
    response: z.object({ kmsConfig: PerOrgKmsConfigSchema.nullable() }),
  }),
  /**
   * Who could approve an org's scan-step exemption besides its requester: the
   * account's seat limit and the seats in use (distinct active members across
   * the account's org and teams, plus pending invitations), and how many teams
   * it has. The pipeline service allows a self-approval only for a sole member
   * of a single-seat account (`seatLimit` 1, `seatsUsed` 1, no teams). Counts,
   * never identities. 404 for an unknown org.
   */
  orgApprovalContext: defineInternalEndpoint({
    id: 'platform.orgApprovalContext',
    service: 'platform',
    method: 'GET',
    path: '/internal/approvals/:orgId/context',
    callers: ['pipeline'],
    auth: SERVICE_TOKEN,
    params: z.object({ orgId: orgIdParam }),
    response: z.object({ seatLimit: z.number().int(), seatsUsed: count, teams: count }),
  }),
  /**
   * The ACCOUNT ROOT of an org (the top of its team ancestry; a flat org is its
   * own root) — what ops-center reserves the dashboards / alertRules /
   * alertDestinations feature quotas against. 404 for an unknown org.
   */
  orgAccountRoot: defineInternalEndpoint({
    id: 'platform.orgAccountRoot',
    service: 'platform',
    method: 'GET',
    path: '/internal/ops/org-account-root/:orgId',
    callers: ['ops-center'],
    auth: OPS_AUTH,
    params: z.object({ orgId: orgIdParam }),
    response: z.object({ orgId: z.string(), rootOrgId: z.string() }),
  }),
  /**
   * One audit-activity aggregation for an ops dashboard panel. The SCOPE is
   * the caller's verified identity as ops-center resolved it from the
   * user's token (`isSuperAdmin` sees every org; anyone else exactly `orgId`,
   * matched as the actor's org OR the affected org — the `GET /audit`
   * predicate). A non-sysadmin scope with no org yields an empty result.
   */
  auditActivity: defineInternalEndpoint({
    id: 'platform.auditActivity',
    service: 'platform',
    method: 'POST',
    path: '/internal/ops/audit-activity',
    callers: ['ops-center'],
    auth: OPS_AUTH,
    params: z.object({}),
    body: z.object({
      query: z.enum(AUDIT_ACTIVITY_QUERIES),
      scope: z.object({ isSuperAdmin: z.boolean(), orgId: z.string().min(1).max(64).optional() }),
      range: z.enum(AUDIT_ACTIVITY_RANGES),
      /** Query end, unix seconds. */
      end: z.number().int().nonnegative(),
      limit: z.number().int().min(1).max(AUDIT_ACTIVITY_MAX_LIMIT),
      vars: z.object({
        event: z.string().max(256).optional(),
        actor: z.string().max(256).optional(),
        requestId: z.string().max(256).optional(),
      }),
    }),
    response: AuditActivityResult,
  }),
  /**
   * Live (not soft-deleted) org ids in id order, at most `limit` — what a
   * sysadmin's `orgs=all` log view enumerates (Loki has no tenant wildcard).
   * Ids only, never names.
   */
  liveOrgIds: defineInternalEndpoint({
    id: 'platform.liveOrgIds',
    service: 'platform',
    method: 'GET',
    path: '/internal/ops/live-org-ids',
    callers: ['ops-center'],
    auth: OPS_AUTH,
    params: z.object({}),
    query: z.object({
      limit: z.unknown().optional().transform((v): number => {
        const n = Number(parseQueryString(v) ?? LIVE_ORG_IDS_MAX);
        return Number.isFinite(n) ? Math.min(LIVE_ORG_IDS_MAX, Math.max(1, Math.trunc(n))) : LIVE_ORG_IDS_MAX;
      }),
    }),
    response: z.object({ orgIds: z.array(z.string()) }),
  }),
} as const;
