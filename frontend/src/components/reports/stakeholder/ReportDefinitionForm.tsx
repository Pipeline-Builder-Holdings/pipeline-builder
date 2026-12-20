// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import {
  REPORT_CADENCES, REPORT_CADENCE_LABELS, REPORT_DEFINITION_LIMITS, REPORT_RECIPIENT_BLOCK_LABELS, REPORT_SCOPE_KINDS, REPORT_SCOPE_KIND_LABELS, REPORT_SECTIONS, REPORT_TEMPLATES, REPORT_TEMPLATE_IDS, WEEK_STARTS, WEEK_START_LABELS,
  isValidTimezone, type ReportCadence, type ReportScopeKind, type ReportSectionId, type ReportTemplateId, type WeekStart,
} from '@pipeline-builder/api-core/report-catalog';
import { permissionLabel } from '@pipeline-builder/api-core/permissions';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Checkbox } from '@/components/ui/Checkbox';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { FormField } from '@/components/ui/FormField';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { useFormState } from '@/hooks/useFormState';
import { useIsDirty } from '@/hooks/useIsDirty';
import { useOrgKeyProviders } from '@/hooks/useOrgKeyProviders';
import { AI_PROVIDER_NAMES } from '@/lib/ai-constants';
import { orgSettingsHref } from '@/lib/org-settings-sections';
import api from '@/lib/api';
import type {
  ReportDefinition,
  ReportDefinitionInput,
  ReportRecipient,
} from '@/lib/api/domains/stakeholder-reports';
import { updateDefinitionAsLoaded } from './update-definition';

// Templates (label, what each is FOR, its cadence and default sections),
// cadences and week starts all come from the shared report catalog: the list the
// reporting route validates with and the Ask agent drafts from.

/**
 * A short, honest timezone list plus whatever the browser is set to.
 *
 * Periods are cut in the REPORT's timezone, not the reader's, so this is a real
 * decision: a weekly report for a team in Chicago that buckets in UTC puts
 * Sunday evening's deploys in the wrong week. The zone already chosen (the
 * report's own, or the org default) leads, then the browser's own zone, because
 * it is right far more often than UTC is.
 */
function timezoneOptions(...lead: (string | undefined)[]): string[] {
  const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const common = [
    'UTC', 'America/Los_Angeles', 'America/Denver', 'America/Chicago', 'America/New_York',
    'Europe/London', 'Europe/Berlin', 'Europe/Madrid', 'Asia/Kolkata', 'Asia/Singapore',
    'Asia/Tokyo', 'Australia/Sydney',
  ];
  // The server's own timezone rule: a zone it would refuse (a stale org default,
  // an odd browser value) is never offered.
  return [...new Set([...lead, local, ...common].filter((z): z is string => !!z && isValidTimezone(z)))];
}

/** The same members, in any order. */
function sameSet(a: readonly string[], b: readonly string[] = []): boolean {
  const set = new Set(b);
  return a.length === b.length && a.every((x) => set.has(x));
}

function sameScope(a: ReportDefinitionInput['scope'], b: ReportDefinitionInput['scope']): boolean {
  return a.kind === b.kind && (a.kind !== 'projects' || sameSet(a.projects ?? [], b.projects));
}

/**
 * Why an address would be skipped, in the catalog's words; a reason this build does
 * not know reads as "not deliverable".
 */
export function blockedLabel(reason?: string): string {
  return reason && Object.hasOwn(REPORT_RECIPIENT_BLOCK_LABELS, reason)
    ? REPORT_RECIPIENT_BLOCK_LABELS[reason as keyof typeof REPORT_RECIPIENT_BLOCK_LABELS]
    : 'not deliverable';
}

interface ReportDefinitionFormProps {
  /** Editing an existing definition, or undefined to create one. */
  definition?: ReportDefinition;
  recipients: ReportRecipient[];
  /**
   * The organization's defaults from reporting settings, for a NEW report. Unset
   * falls back to the browser's zone and Monday. The form always sends both
   * fields, so the server's own policy fallback never reaches a web-made report —
   * the defaults have to be applied here.
   */
  orgDefaults?: { timezone?: string | null; weekStart?: string | null };
  /** `reports:rollup` — a rollup scope is refused at save without it. */
  canRollup: boolean;
  /** `reports:publish` — turning auto-send on is refused at save without it. */
  canPublish: boolean;
  /**
   * Whether this instance can send email at all. `false` ⇒ delivery is IN-APP ONLY, and the
   * form says so before the lead picks a distribution list — platform's mailer reports a
   * disabled send as success, so otherwise the first sign of trouble is a manager saying
   * they never got it.
   */
  emailAvailable?: boolean;
  readOnly?: boolean;
  onSaved: (definition: ReportDefinition) => void;
  onCancel: () => void;
  /** Told whenever the form gains or loses unsaved edits, so the host can ask before replacing it. */
  onDirtyChange?: (dirty: boolean) => void;
}

/**
 * Create or edit a saved report.
 *
 * The form deliberately surfaces three things a picker would hide: the TIMEZONE the period
 * is cut in, which recipients are actually deliverable, and whether this installation can
 * send email at all. A lead who schedules a report to three addresses — two never
 * confirmed, on an instance with no SMTP — should learn that here, not from a manager
 * saying they never got it.
 */
export function ReportDefinitionForm({
  definition, recipients, orgDefaults, canRollup, canPublish, emailAvailable = true, readOnly = false, onSaved, onCancel, onDirtyChange,
}: ReportDefinitionFormProps) {
  const form = useFormState();
  const [name, setName] = useState(definition?.name ?? '');
  const [template, setTemplate] = useState<ReportTemplateId>(definition?.template ?? REPORT_TEMPLATE_IDS[0]);
  // The report's own list (Ask and the CLI save custom ones), else the template's.
  // Always sent: a PUT naming a template resets the sections unless it names them too.
  const [sections, setSections] = useState<readonly ReportSectionId[]>(
    definition?.sections.length ? definition.sections : REPORT_TEMPLATES[template].sections,
  );
  const [cadence, setCadence] = useState<ReportCadence>(definition?.cadence ?? 'weekly');
  const orgWeekStart = WEEK_STARTS.find((w) => w === orgDefaults?.weekStart);
  const orgZone = orgDefaults?.timezone?.trim();
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [timezone, setTimezone] = useState(
    definition?.timezone
      ?? (orgZone && isValidTimezone(orgZone) ? orgZone : browserZone && isValidTimezone(browserZone) ? browserZone : 'UTC'),
  );
  const [weekStart, setWeekStart] = useState<WeekStart>(definition?.weekStart ?? orgWeekStart ?? 'monday');
  const [scopeKind, setScopeKind] = useState<ReportScopeKind>(definition?.scope.kind ?? 'org');
  const [projects, setProjects] = useState((definition?.scope.projects ?? []).join(', '));
  const [autoSend, setAutoSend] = useState(definition?.autoSend ?? false);
  const [selected, setSelected] = useState<string[]>(definition?.recipients ?? []);
  // Scheduled runs draft their summary on ONE org-saved key, named here — or none.
  const [aiProvider, setAiProvider] = useState<string | null>(definition?.aiProvider ?? null);
  const orgKeys = useOrgKeyProviders();
  const savedKeys = orgKeys.data?.providers ?? [];
  // A provider saved on the report whose org key has gone since: kept (and shown)
  // until the lead changes it, so a save never silently drops it — but said.
  const staleProvider = aiProvider && orgKeys.data?.loaded && !savedKeys.some((p) => p.id === aiProvider) ? aiProvider : null;

  const dirty = useIsDirty({ name, template, sections, cadence, timezone, weekStart, scopeKind, projects, autoSend, selected, aiProvider });
  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);

  // The seeded zone is always an option, even one outside the short list (a
  // report saved in, or an org default of, `America/Phoenix`).
  const [zones] = useState(() => timezoneOptions(timezone));

  /** Picking a template moves the cadence and sections with it — that is what the template means. */
  const pickTemplate = (id: ReportTemplateId) => {
    setTemplate(id);
    setCadence(REPORT_TEMPLATES[id].cadence);
    setSections(REPORT_TEMPLATES[id].sections);
  };

  const toggleRecipient = (id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((r) => r !== id) : [...prev, id]));
  };

  const undeliverable = recipients.filter((r) => selected.includes(r.id) && !r.deliverable);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const scope: ReportDefinitionInput['scope'] = scopeKind === 'projects'
      ? { kind: 'projects', projects: projects.split(',').map((p) => p.trim()).filter(Boolean) }
      : { kind: scopeKind };
    const fields = { name: name.trim(), template, sections: [...sections], cadence, timezone, weekStart };
    await form.run(
      async () => {
        const res = definition
          ? await updateDefinitionAsLoaded(definition, {
            ...fields,
            // Sent only when changed: the server checks each against a permission
            // (`reports:rollup` for a rollup scope; `reports:publish` for auto-send and
            // an auto-sending report's recipients) or the org's saved keys, so
            // re-sending an unchanged one would refuse a plain rename.
            ...(sameScope(scope, definition.scope) ? {} : { scope }),
            ...(sameSet(selected, definition.recipients) ? {} : { recipients: selected }),
            ...(autoSend === definition.autoSend ? {} : { autoSend }),
            ...(aiProvider === (definition.aiProvider ?? null) ? {} : { aiProvider }),
          })
          : await api.createReportDefinition({ ...fields, scope, recipients: selected, autoSend, aiProvider });
        if (!res.success || !res.data) throw new Error('Could not save the report');
        return res.data.definition;
      },
      { onSuccess: onSaved },
    );
  };

  return (
    <Card>
      <form onSubmit={submit} className="space-y-4">
        <h3 className="h3">{definition ? 'Edit report' : 'New report'}</h3>
        <ErrorAlert message={form.error} onDismiss={form.reset} />

        <FormField label="Name" required hint="What a manager will see at the top of the report.">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={REPORT_DEFINITION_LIMITS.name} required placeholder="Platform team — weekly delivery" />
        </FormField>

        <FormField label="Template" hint={REPORT_TEMPLATES[template].description}>
          <Select value={template} onChange={(e) => pickTemplate(e.target.value as ReportTemplateId)}>
            {REPORT_TEMPLATE_IDS.map((id) => <option key={id} value={id}>{REPORT_TEMPLATES[id].label}</option>)}
          </Select>
        </FormField>
        {/* What the report puts in front of a manager, in reading order. None is
            marked locked: this form is only reachable with the Stakeholder Reports
            add-on, which covers the gated sections inside a report (the catalog's
            REPORT_FEATURE_SUBSTITUTES). */}
        <div className="text-xs text-fg-muted">
          <p>Sections in this report:</p>
          <ul className="mt-0.5 list-disc pl-5" data-testid="report-template-sections">
            {sections.map((id) => <li key={id}>{REPORT_SECTIONS[id].label}</li>)}
          </ul>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <FormField label="Cadence">
            <Select value={cadence} onChange={(e) => setCadence(e.target.value as ReportCadence)}>
              {REPORT_CADENCES.map((c) => <option key={c} value={c}>{REPORT_CADENCE_LABELS[c]}</option>)}
            </Select>
          </FormField>
          <FormField
            label="Timezone"
            hint="Periods are cut in this zone. A team in Chicago reporting in UTC gets Sunday evening's deploys in the wrong week."
          >
            <Select value={timezone} onChange={(e) => setTimezone(e.target.value)}>
              {zones.map((z) => <option key={z} value={z}>{z}</option>)}
            </Select>
          </FormField>
        </div>

        {cadence === 'weekly' && (
          <FormField label="Week starts on">
            <Select value={weekStart} onChange={(e) => setWeekStart(e.target.value as WeekStart)}>
              {WEEK_STARTS.map((w) => <option key={w} value={w}>{WEEK_START_LABELS[w]}</option>)}
            </Select>
          </FormField>
        )}

        <FormField
          label="Covers"
          hint={scopeKind === 'rollup' && !canRollup
            ? `Rolling up your descendant teams needs the “${permissionLabel('reports:rollup')}” permission.`
            : undefined}
        >
          <Select value={scopeKind} onChange={(e) => setScopeKind(e.target.value as typeof scopeKind)}>
            {REPORT_SCOPE_KINDS.map((k) => (
              <option key={k} value={k} disabled={k === 'rollup' && !canRollup}>
                {REPORT_SCOPE_KIND_LABELS[k]}{k === 'rollup' && !canRollup ? ' — needs permission' : ''}
              </option>
            ))}
          </Select>
        </FormField>

        {scopeKind === 'projects' && (
          <FormField label="Projects" hint="Comma-separated project names.">
            <Input value={projects} onChange={(e) => setProjects(e.target.value)} placeholder="atlas, billing" />
          </FormField>
        )}

        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-fg">Recipients</legend>
          {recipients.length === 0 ? (
            <p className="text-sm text-fg-muted">
              No addresses yet. Add them on the Recipients tab — an external address has to confirm by email
              before anything is delivered to it.
            </p>
          ) : recipients.map((r) => (
            <label key={r.id} className="flex items-center gap-2 text-sm">
              <Checkbox checked={selected.includes(r.id)} onChange={() => toggleRecipient(r.id)} />
              <span>
                {r.email}
                {!r.deliverable && (
                  <span className="ml-2 text-xs text-warning-strong">{blockedLabel(r.blockedReason)}</span>
                )}
              </span>
            </label>
          ))}
        </fieldset>

        {undeliverable.length > 0 && (
          <p className="text-xs text-warning-strong" role="status">
            {undeliverable.length} selected {undeliverable.length === 1 ? 'address' : 'addresses'} would be skipped today.
            They stay on the report and start receiving it once they are deliverable.
          </p>
        )}

        {/* Said before the choice, not after the first missed report. A disabled send is
            reported as a SUCCESS by the mail layer, so without this an install with no SES
            or SMTP — which is most local and minikube ones — would record every report as
            delivered to managers who never received it. */}
        {!emailAvailable && (
          <p className="text-xs text-warning-strong" role="status" data-testid="email-unavailable">
            This installation has no outbound email configured, so reports are delivered
            in-app only. Recipients you pick here stay on the report and will be emailed once
            email is set up; until then, share a published report with a link.
          </p>
        )}

        <FormField
          label="AI provider for scheduled drafts"
          hint="Scheduled runs draft the executive summary on this saved organization key. Choose None to write it yourself."
        >
          <Select value={aiProvider ?? ''} onChange={(e) => setAiProvider(e.target.value || null)}>
            <option value="">None (no AI draft)</option>
            {savedKeys.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            {aiProvider && !savedKeys.some((p) => p.id === aiProvider) && (
              // "no org key" only once the config says so: loading or unreadable, it is unknown.
              <option value={aiProvider}>{`${AI_PROVIDER_NAMES[aiProvider] ?? aiProvider}${staleProvider ? ' — no org key' : ''}`}</option>
            )}
          </Select>
        </FormField>
        {/* Only "None" is offered: say why, and where a key is added. */}
        {orgKeys.data?.loaded && savedKeys.length === 0 && (
          <p className="text-xs text-fg-muted" data-testid="ai-provider-none-saved">
            No organization AI key is saved, so scheduled drafts are off. An organization administrator can add one
            in <Link href={orgSettingsHref('ai')} className="text-link">AI providers settings</Link>.
          </p>
        )}
        {staleProvider && (
          <p className="text-xs text-warning-strong" role="alert" data-testid="ai-provider-stale">
            {AI_PROVIDER_NAMES[staleProvider] ?? staleProvider} no longer has an organization key, so scheduled drafts are
            refused until you choose one of your saved keys — or None.
          </p>
        )}

        {/* Turning it on is a publish decision; turning a saved one off is not. */}
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={autoSend}
            disabled={!canPublish && !definition?.autoSend}
            onChange={(e) => setAutoSend(e.target.checked)}
          />
          <span>Publish automatically, without my review</span>
        </label>
        <p className="text-xs text-fg-muted">
          Off by default. The review step is where you add the context the numbers cannot:
          &ldquo;we paused deploys Tuesday for the migration&rdquo;.
          {!canPublish && ` Turning it on needs the “${permissionLabel('reports:publish')}” permission.`}
        </p>

        <div className="flex gap-2">
          <Button type="submit" loading={form.loading} readOnly={readOnly}>
            {definition ? 'Save changes' : 'Create report'}
          </Button>
          <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}
