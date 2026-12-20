// Copyright 2026 Pipeline Builder Contributors
// SPDX-License-Identifier: Apache-2.0

import { useState, useRef, useEffect, useCallback, useId } from 'react';
import { formatDateTime } from '@/lib/format';
import { useMutation } from '@/hooks/useMutation';
import { useEntityFetch } from '@/hooks/useEntityFetch';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { LoadingSpinner } from '@/components/ui/Loading';
import { Modal } from '@/components/ui/Modal';
import { ReadonlyField } from '@/components/ui/ReadonlyField';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { ConcurrencyConflictAlert } from '@/components/ui/ConcurrencyConflictAlert';
import { SuccessAlert } from '@/components/ui/SuccessAlert';
import api from '@/lib/api';
import { formatError } from '@/lib/constants';
import { expectedUpdatedAtOf, isConcurrencyConflict } from '@/lib/api/concurrency';
import type { PipelineTemplate, TemplateVisibility } from '@/types';
import { VisibilitySelect, visibilityHint } from '@/components/ui/VisibilitySelect';
import FormBuilderTab, { FormBuilderTabRef } from './FormBuilderTab';
import { JsonPreviewPanel } from './JsonPreviewPanel';
import { useBuilderWizard } from '@/hooks/useBuilderWizard';
import CollapsibleSection from './editors/CollapsibleSection';
import { WIZARD_STEPS } from '@/lib/wizard-validation';
import { useAutoCloseTimer } from '@/hooks/useAutoCloseTimer';
import { BLANK_EDITABLE_INPUT, templateInputsProblem, toEditableInputs, toTemplateInputs, type EditableInput } from '@/lib/template-inputs';
import { TemplateInputsEditor } from './editors/TemplateInputsEditor';

/** The template fields this modal owns, as one comparable value. */
function ownFieldsKey(f: { name: string; category: string; visibility: TemplateVisibility; inputs: EditableInput[] }): string {
  return JSON.stringify([f.name, f.category, f.visibility, f.inputs]);
}

/** Props for {@link EditTemplateModal}. */
interface EditTemplateModalProps {
  /** The row to edit; the full record is fetched by id on mount. */
  template: PipelineTemplate;
  /** `templates:publish` — required to change access to/from PUBLIC. */
  canPublish: boolean;
  /** Callback to close the modal. */
  onClose: () => void;
  /** Callback invoked after a successful save so the parent can refresh its list. */
  onSaved: () => void;
}

/**
 * Modal for editing an existing pipeline template.
 *
 * Fetches the full template record by ID on mount, then renders a wizard-mode
 * FormBuilderTab pre-populated with the template's props (where vars/metadata/
 * stages are edited). Additional template-only fields (name, category, access,
 * and the declared inputs) are edited alongside the config on the first step.
 */
export default function EditTemplateModal({ template, canPublish, onClose, onSaved }: EditTemplateModalProps) {
  const uid = useId();
  const [name, setName] = useState(template.name);
  const [category, setCategory] = useState(template.category);
  const [visibility, setVisibility] = useState<TemplateVisibility>(template.visibility ?? 'private');
  const [inputs, setInputs] = useState<EditableInput[]>(toEditableInputs(template.inputs));

  const [validationError, setValidationError] = useState<string | null>(null);
  // A 412: the template changed since this form loaded it (optimistic concurrency).
  const [conflict, setConflict] = useState(false);
  const saveM = useMutation({
    fn: (data: Parameters<typeof api.updatePipelineTemplate>[1]) => api.updatePipelineTemplate(template.id, data),
    scopeKey: template.id,
    errorFallback: 'Failed to update template',
    // A refused step (security failure behavior, scan threshold floor) shows on its field too.
    onError: (err) => { if (isConcurrencyConflict(err)) setConflict(true); else formRef.current?.showServerErrors(err); },
  });
  const { run: saveAsync, pending: loading, reset: clearError } = saveM;
  const error = conflict ? null : saveM.error;
  const [success, setSuccess] = useState<string | null>(null);
  // The `updatedAt` a save left behind: a second save before the modal closes
  // is based on THIS version, not the loaded one (which would be a conflict with itself).
  const [savedUpdatedAt, setSavedUpdatedAt] = useState<string | undefined>(undefined);

  const formRef = useRef<FormBuilderTabRef>(null);
  const { currentStep, setCurrentStep, next: handleNext, prev: handlePrevious, reset: resetWizard, scrollRef, preview } = useBuilderWizard(formRef);
  // The builder owns the bulk of the form, so it reports its own edits; the
  // fields this modal owns are compared here. Together they gate the discard prompt.
  // The baseline is the fetched record (re-taken after a save), not the list
  // row this opened with: the row may omit `inputs`, so seeding them is not an edit.
  const [formDirty, setFormDirty] = useState(false);
  const [ownBaseline, setOwnBaseline] = useState<string | null>(null);
  const ownFieldsDirty = ownBaseline !== null && ownFieldsKey({ name, category, visibility, inputs }) !== ownBaseline;

  const autoClose = useAutoCloseTimer();

  // Fetch full template data by ID to ensure props/inputs are populated. No
  // list-row fallback: editing a row after a failed read would save stale or
  // missing props over the template's real ones.
  // useEntityFetch only re-fetches when `id` changes, so stale re-mounts during
  // the 1.5s success-close window won't overwrite user edits.
  const fetchTemplate = useCallback(async (id: string): Promise<PipelineTemplate> => {
    const response = await api.getPipelineTemplate(id);
    if (!response.data?.template) throw new Error(response.message || 'Failed to load template');
    return response.data.template;
  }, []);
  const { entity: t, fetching, error: fetchError, reload } = useEntityFetch<PipelineTemplate>(template.id, fetchTemplate);
  const loadingRecord = fetching || !t;

  // Reset wizard/preview state when the fetched template changes (parent may keep
  // us mounted within the close window).
  useEffect(() => {
    resetWizard();
    setSuccess(null);
  }, [template.id, resetWizard]);

  // Seed editable fields from the fetched (full) record.
  useEffect(() => {
    if (!t) return;
    setSavedUpdatedAt(undefined);
    setName(t.name);
    setCategory(t.category);
    setVisibility(t.visibility ?? 'private');
    const seededInputs = toEditableInputs(t.inputs);
    setInputs(seededInputs);
    setOwnBaseline(ownFieldsKey({ name: t.name, category: t.category, visibility: t.visibility ?? 'private', inputs: seededInputs }));
  }, [t]);

  // Re-read the record after a concurrency conflict; the builder remounts on the
  // new `updatedAt` (below) and the seed effect resets the template fields.
  const handleReload = () => {
    setConflict(false);
    clearError();
    setValidationError(null);
    setSuccess(null);
    resetWizard();
    reload();
  };

  const handlePreview = () => {
    clearError();
    preview.show(formRef.current?.getPropsPreview() ?? null);
  };

  const handleSave = async () => {
    clearError();
    setConflict(false);
    setValidationError(null);
    setSuccess(null);

    // Say WHY a save is refused (as the create modal does) — bouncing to step one
    // with no message read as a broken Save button.
    if (!name.trim()) {
      setValidationError('Template name is required.');
      formRef.current?.goToStep(0);
      return;
    }
    const inputsProblem = templateInputsProblem(inputs);
    if (inputsProblem) {
      setValidationError(inputsProblem);
      formRef.current?.goToStep(0);
      return;
    }

    const parsedProps = formRef.current?.getProps() ?? null;
    if (!parsedProps) return;

    // Get description/keywords from form state.
    const desc = formRef.current?.getDescription() ?? t?.description ?? '';
    const kw = formRef.current?.getKeywords() ?? t?.keywords?.join(', ') ?? '';

    const response = await saveAsync({
      name: name.trim(),
      description: desc,
      keywords: kw.split(',').map((k) => k.trim()).filter((k) => k),
      category: category.trim() || 'general',
      visibility,
      props: parsedProps,
      inputs: toTemplateInputs(inputs),
      // The version this edit was based on: a concurrent edit is a 412, not an overwrite.
      expectedUpdatedAt: savedUpdatedAt ?? expectedUpdatedAtOf(t),
    });

    if (response?.success) {
      // Saved: nothing is unsaved during the close window.
      formRef.current?.markPristine();
      setOwnBaseline(ownFieldsKey({ name, category, visibility, inputs }));
      setSuccess('Template updated successfully!');
      setSavedUpdatedAt(expectedUpdatedAtOf(response.data?.template));
      onSaved();
      autoClose.schedule(onClose, 1500);
    }
  };

  const isLastStep = currentStep === WIZARD_STEPS.length - 1;

  // Template-only fields (name / category / access / inputs), injected into the
  // FormBuilderTab's first step alongside the pipeline config.
  const templateMetaSlot = (
    <div className="mt-4 pt-4 border-t border-default space-y-4">
      <h3 className="text-sm font-medium text-fg-muted">Template details</h3>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label className="label" htmlFor={`${uid}-template-name`}>Template name</label>
          <Input id={`${uid}-template-name`} value={name} onChange={(e) => setName(e.target.value)} placeholder="node-service" disabled={loading} />
        </div>
        <div>
          <label className="label" htmlFor={`${uid}-category`}>Category</label>
          <Input id={`${uid}-category`} value={category} onChange={(e) => setCategory(e.target.value)} placeholder="backend" disabled={loading} />
        </div>
      </div>

      <div>
        <label className="label" htmlFor="template-visibility">Visibility</label>
        <VisibilitySelect
          id="template-visibility"
          value={visibility}
          onChange={setVisibility}
          canPublish={canPublish}
          disabled={loading}
        />
        <p className="text-xs text-fg-subtle mt-1">{visibilityHint(canPublish, 'templates:publish')}</p>
      </div>

      {/* Inputs (parameters) — declared vars users fill in on instantiate. */}
      <TemplateInputsEditor
        value={inputs}
        onChange={setInputs}
        blank={BLANK_EDITABLE_INPUT}
        disabled={loading}
        description={<>Each input maps to a <code>{'{{ vars.<name> }}'}</code> value referenced in the template body above.</>}
      />
    </div>
  );

  const jsonPreview = <JsonPreviewPanel preview={preview} edit={{ subject: 'template', disabled: loading }} />;

  // A function footer: Modal hands it the guarded close, so Cancel asks before
  // discarding unsaved edits exactly as Escape / the backdrop / the X do.
  const footer = (requestClose: () => void) => (
    <div className="flex items-center justify-between">
      <Button
        variant="secondary"
        onClick={handlePreview}
        disabled={loading || loadingRecord}
      >
        {preview.open ? 'Refresh JSON' : 'Edit JSON'}
      </Button>

      <div className="flex items-center space-x-3">
        <Button variant="secondary" onClick={requestClose} disabled={loading}>
          Cancel
        </Button>

        {currentStep > 0 && (
          <Button variant="secondary" onClick={handlePrevious} disabled={loading || loadingRecord}>
            <ChevronLeft className="w-4 h-4 mr-1" />
            Previous
          </Button>
        )}

        {!isLastStep ? (
          <Button onClick={handleNext} disabled={loading || loadingRecord}>
            Next
            <ChevronRight className="w-4 h-4 ml-1" />
          </Button>
        ) : (
          <Button onClick={handleSave} disabled={loading || loadingRecord}>
            {loading ? (<><LoadingSpinner size="sm" className="mr-2" label={null} />Saving...</>) : 'Save Changes'}
          </Button>
        )}
      </div>
    </div>
  );

  return (
    <Modal
      title="Edit template"
      onClose={onClose}
      maxWidth="max-w-4xl"
      tall
      scrollRef={scrollRef}
      preFooter={jsonPreview}
      footer={footer}
      dirty={formDirty || ownFieldsDirty}
      busy={loading}
    >
      {/* A failed read, or a failed reload after a conflict (the form below is then still the older version). */}
      <ErrorAlert message={validationError ?? error ?? (fetchError ? formatError(fetchError, 'Failed to load template') : null)} className="mb-4" />
      <ConcurrencyConflictAlert show={conflict} onReload={handleReload} reloading={fetching} className="mb-4" />
      <SuccessAlert message={success} className="mb-4" />

      {!t && fetchError ? null : loadingRecord || !t ? (
        <div className="flex justify-center py-12"><LoadingSpinner size="lg" /></div>
      ) : (
        <>
          {/* System Information (collapsible, read-only) */}
          <div className="mb-4">
            <CollapsibleSection title="System information" hasContent={true}>
              <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-4">
                <ReadonlyField label="ID" value={t.id} valueClassName="font-mono" />
                <ReadonlyField label="Org ID" value={t.orgId} />
                <ReadonlyField label="Created by" value={t.createdBy} />
                <ReadonlyField label="Created at" value={formatDateTime(t.createdAt)} />
                <ReadonlyField label="Updated by" value={t.updatedBy} />
                <ReadonlyField label="Updated at" value={formatDateTime(t.updatedAt)} />
              </div>
            </CollapsibleSection>
          </div>

          <FormBuilderTab
            key={t.updatedAt}
            ref={formRef}
            onDirtyChange={setFormDirty}
            disabled={loading}
            initialProps={t.props}
            initialDescription={t.description || ''}
            initialKeywords={t.keywords?.join(', ') || ''}
            currentStep={currentStep}
            onStepChange={setCurrentStep}
            accessStatusSlot={templateMetaSlot}
            hideToolchain
          />
        </>
      )}
    </Modal>
  );
}
