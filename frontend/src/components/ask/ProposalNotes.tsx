// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { AlertTriangle, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { ComplianceNote, Proposal, TemplateValidationNote } from './proposal';

/**
 * What the tools found out about a draft before handing it over: the org's own
 * policy verdict, and (for templates and pipelines) whether the create route would refuse it.
 *
 * Both are rendered ABOVE the fold rather than inside the review disclosure. A
 * draft that violates a rule the org wrote, or that the create route would
 * 400, is the first thing worth knowing — burying it behind a summary is how a
 * confident-sounding answer ends in a 403 nobody predicted.
 */
function Compliance({ note }: { note: ComplianceNote }) {
  if (note.checked === false) {
    return (
      <p className="mt-1 flex items-start gap-1 text-2xs text-warning-strong" data-testid="ask-compliance-unchecked">
        <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
        <span>Not checked against the organization&apos;s compliance rules{note.unavailable ? `: ${note.unavailable}` : '.'}</span>
      </p>
    );
  }
  const findings = [...(note.violations ?? []), ...(note.warnings ?? [])];
  if (findings.length === 0) {
    // A pass with rules left unjudged is NOT a clean pass, and saying so is the
    // same principle as putting this above the fold: the reader decides whether
    // to act on the verdict, so the verdict must not sound more certain than it
    // is. Some rules cannot be judged on a draft (they need a built artifact).
    const skipped = note.rulesSkipped ?? 0;
    // No rule was judged at all (an org with no rules, or one exempt from them):
    // "passes" would claim a verdict nobody reached.
    if (note.rulesEvaluated === 0 && skipped === 0) {
      return (
        <p className="mt-1 flex items-center gap-1 text-2xs text-fg-muted" data-testid="ask-compliance-none">
          <ShieldCheck className="h-3 w-3 shrink-0" />
          No compliance rules apply to this draft.
        </p>
      );
    }
    return (
      <p className="mt-1 flex items-center gap-1 text-2xs text-success" data-testid="ask-compliance-ok">
        <ShieldCheck className="h-3 w-3 shrink-0" />
        {skipped > 0
          ? `Passes the rules that can be judged on a draft — ${skipped} could not be.`
          : 'Passes the organization’s compliance rules.'}
      </p>
    );
  }
  return (
    <div className={`mt-1 text-2xs ${note.blocked ? 'text-danger' : 'text-warning-strong'}`} data-testid="ask-compliance-findings">
      <p className="flex items-center gap-1">
        <ShieldAlert className="h-3 w-3 shrink-0" />
        {note.blocked ? 'Compliance would BLOCK this — creating it will be refused.' : 'Compliance warnings.'}
      </p>
      <ul className="mt-0.5 list-disc pl-5">
        {findings.slice(0, 6).map((f, i) => (
          // A rule can appear as both a violation and a warning, so the index keeps keys unique.
          <li key={`${i}:${f.ruleId ?? f.ruleName ?? ''}`}>{f.ruleName ? `${f.ruleName}: ` : ''}{f.message}</li>
        ))}
      </ul>
    </div>
  );
}

function Validation({ note, kind }: { note: TemplateValidationNote; kind: Proposal['kind'] }) {
  const what = kind === 'pipeline' ? 'pipeline' : 'template';
  if (note.checked === false) {
    return (
      <p className="mt-1 flex items-start gap-1 text-2xs text-warning-strong" data-testid="ask-validation-unchecked">
        <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
        <span>Not run through the create check{note.unavailable ? `: ${note.unavailable}` : '.'} Creating it may still be refused.</span>
      </p>
    );
  }
  if (note.valid !== false) return null;
  return (
    <div className="mt-1 text-2xs text-danger" data-testid="ask-validation">
      <p className="flex items-center gap-1"><AlertTriangle className="h-3 w-3 shrink-0" /> The {what} as drafted would be refused:</p>
      <ul className="mt-0.5 list-disc pl-5">
        {(note.errors ?? []).slice(0, 6).map((e, i) => <li key={`e${i}`}>{e.field ? `${e.field}: ` : ''}{e.message}</li>)}
        {(note.cycles ?? []).map((c, i) => <li key={`c${i}`}>Reference cycle: {c.join(' -> ')}</li>)}
        {(note.undeclaredVars ?? []).length > 0 && <li>Undeclared variables: {(note.undeclaredVars ?? []).join(', ')}</li>}
      </ul>
    </div>
  );
}

/** The policy / validation verdicts a proposal arrived with, if any. */
export function ProposalNotes({ p }: { p: Proposal }) {
  return (
    <>
      {p.compliance && <Compliance note={p.compliance} />}
      {p.validation && <Validation note={p.validation} kind={p.kind} />}
    </>
  );
}
