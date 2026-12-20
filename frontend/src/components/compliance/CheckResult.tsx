// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { AlertTriangle, CheckCircle, XCircle } from 'lucide-react';
import type { ComplianceCheckResult } from '@/types/compliance';

/** One finding list of a check, by how it renders. */
const FINDINGS = [
  { key: 'violations', icon: XCircle, tone: 'text-danger' },
  { key: 'warnings', icon: AlertTriangle, tone: 'text-warning' },
] as const satisfies ReadonlyArray<{ key: 'violations' | 'warnings'; icon: typeof XCircle; tone: string }>;

/**
 * What a compliance check answered: pass/fail, how many rules ran, and each
 * violation and warning. `passed` / `failed` are the verdict in the caller's
 * words (a dry run "Passed", a subscription preview "Would pass").
 */
export function CheckResult({ result, passed, failed, className = '' }: {
  result: ComplianceCheckResult;
  passed: string;
  failed: string;
  className?: string;
}) {
  const Verdict = result.passed ? CheckCircle : XCircle;
  return (
    <div className={`rounded-lg bg-surface-muted p-3 text-sm ${className}`.trim()}>
      <div className="mb-1 flex items-center gap-3">
        <span className="flex items-center gap-1 text-xs">
          <Verdict className={`h-3.5 w-3.5 ${result.passed ? 'text-success' : 'text-danger'}`} aria-hidden="true" />
          {result.passed ? passed : failed}
        </span>
        <span className="text-xs text-fg-muted">{result.rulesEvaluated} rules evaluated</span>
      </div>
      {FINDINGS.map(({ key, icon: Icon, tone }) => result[key].map((f, i) => (
        <div key={`${key}-${i}`} className={`flex items-center gap-1.5 text-xs ${tone}`}>
          <Icon className="h-3 w-3 shrink-0" aria-hidden="true" /> {f.ruleName}: {f.message}
        </div>
      )))}
    </div>
  );
}
