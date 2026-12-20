import { useEffect, useState, useImperativeHandle, forwardRef, useId } from 'react';
import { Sparkles } from 'lucide-react';
import type { BuilderProps } from '@/types';
import { LoadingSpinner } from '@/components/ui/Loading';
import { Textarea } from '@/components/ui/Textarea';
import { Button } from '@/components/ui/Button';
import { ErrorAlert } from '@/components/ui/ErrorAlert';
import { AiProviderModelPicker } from '@/components/ui/AiProviderModelPicker';
import { AIServedBy } from '@/components/ui/AIServedBy';
import { AIQuotaHint } from '@/components/ui/AIQuotaHint';
import { useAIQuota } from '@/hooks/useAIQuota';
import { aiKeySource, aiQuotaBlocked } from '@/lib/ai-quota';
import { useAIProviders } from '@/hooks/useAIProviders';
import { useAiStreamGeneration } from '@/hooks/useAiStreamGeneration';
import api from '@/lib/api';
import { AI_MAX_PROMPT_LENGTH } from '@/lib/constants';
import { useUnmountedRef } from '@/hooks/useUnmountedRef';
import { useAiDraftOutcome } from '@/hooks/useAiDraftOutcome';
import { draftNameOf, GeneratedConfigReview, GenerationProgress, stageProgress, useGeneratedProps } from '@/components/pipeline/GeneratedConfigReview';
import { useReportDraftName, type PipelineDraftName } from '@/components/pipeline/DeployWithField';
import { usePipelineIdentity } from '@/hooks/usePipelineIdentity';
import { IDLE_PIPELINE_CHECK, useReportCheckDraft, type CheckDraft, type PipelineCheckState } from '@/hooks/usePipelineCheck';
import { refineStream } from '@/lib/refine-draft';
import { useGeneratedDraft, type DraftSnapshot, type GeneratedDraftResult } from '@/hooks/internal/useGeneratedDraft';
import { ReplaceDraftDialog } from '@/components/pipeline/ReplaceDraftDialog';
import { codestarRepoGitUrl, draftSource, type SourcePick } from '@/lib/pipeline-source-draft';
import type { SourceSummary } from '@/lib/source-options';
import { SourceConnectionPicker } from '@/components/pipeline/SourceConnectionPicker';
import { ConnectionArnField } from '@/components/pipeline/editors/ConnectionArnField';
import { MissingPluginsReview, missingPluginProblems } from '@/components/pipeline/AnalysisResultPanel';
import { useAuthGuard } from '@/hooks/useAuthGuard';
import { useMissingPluginProposal } from '@/hooks/internal/useMissingPluginProposal';

/**
 * Methods exposed to the parent modal via ref. Intentionally identical to
 * {@link import('./GitUrlTab').GitUrlTabRef} so CreatePipelineModal can resolve
 * props/description/keywords through one uniform interface regardless of which
 * AI mode produced them.
 */
export interface PromptGenerateTabRef {
  /** Returns generated BuilderProps, or null if not yet generated. */
  getProps: () => Promise<BuilderProps | null>;
  /** Returns the AI-generated description string. */
  getDescription: () => string;
  /** Returns the AI-generated keywords as a comma-separated string. */
  getKeywords: () => string;
  /** The pipeline was created from this tab's draft (reports accepted / edited-then-accepted). */
  markAccepted: () => void;
}

/** Props for the PromptGenerateTab component. */
interface PromptGenerateTabProps {
  /** Whether the tab inputs should be disabled. */
  disabled?: boolean;
  /** The generated draft's name (project, pipeline name) as it settles — null while there is none usable. */
  onDraftChange?: (draft: PipelineDraftName | null) => void;
  /** The draft the modal's Check validates (null while there is none, or it is streaming). */
  onCheckDraft?: (draft: CheckDraft | null) => void;
  /** The modal's Check of this tab's draft (idle outside the modal). */
  check?: PipelineCheckState;
  /** Whether the tab holds a draft the discard prompt must protect. */
  onDirtyChange?: (dirty: boolean) => void;
  /** Move the draft (wrapper JSON) into the Upload tab's editor. */
  onEditJson?: (json: string) => void;
  /** The create form's "Deploy with" runner and region — whose account the Source connection lists. */
  deployTarget?: { runnerId: string; region: string } | null;
  /** The runner's account and how the source reads (the deploy summary, and a pasted ARN's mismatch); null without one. */
  onSourceSummaryChange?: (summary: SourceSummary | null) => void;
}

/**
 * Pipeline-create mode that generates a full pipeline configuration from a
 * free-text prompt via `POST /api/pipelines/generate/stream` (SSE). Mirrors the
 * plugin prompt builder's UX and shares GitUrlTab's review (GeneratedConfigReview),
 * but drives the prompt endpoint instead of repo analysis.
 */
const PromptGenerateTab = forwardRef<PromptGenerateTabRef, PromptGenerateTabProps>(
  ({ disabled, onDraftChange, onCheckDraft, check = IDLE_PIPELINE_CHECK, onDirtyChange, onEditJson, deployTarget, onSourceSummaryChange }, ref) => {
    const uid = useId();
    const [prompt, setPrompt] = useState('');
    const { organization } = usePipelineIdentity();
    // A codestar draft's source: a listed connection, the stored GitHub token, or a pasted ARN (the Git URL tab's picker).
    const [sourcePick, setSourcePick] = useState<SourcePick>({ type: 'codestar', connectionArn: '' });

    const ai = useAIProviders(() => api.getAIProviders());
    const { generating, error, preview: previewJson, setError, setPreview: setPreviewJson, incomplete, failed, generate } = useAiStreamGeneration();
    const { can } = useAuthGuard();
    // The plugins the draft needs that the org lacks (the stream's missing-plugins event).
    const plugins = useMissingPluginProposal(setError);
    const generated = useGeneratedDraft(setPreviewJson);
    const {
      generatedProps, setGeneratedProps, stageCount, generatedDescription, generatedKeywords,
      projectOverride, setProjectOverride, servedBy, usage, validationWarnings,
    } = generated;
    // Read on open and after each generation — "N AI calls left" before the click.
    const { quota } = useAIQuota(generating);
    const keySource = aiKeySource(ai);
    const quotaBlocked = aiQuotaBlocked(quota?.summary, keySource);

    const { onPluginChange, onRemoveStep, onRemoveStage, removal, undoRemoval, withOverrides, draftContent, projectError } = useGeneratedProps({
      generatedProps, setGeneratedProps, setPreviewJson, projectOverride, organization,
      // Only a codestar draft takes a connection (this tab offers no source switch).
      sourceOverrides: draftSource(generatedProps)?.type === 'codestar' ? { source: sourcePick } : {},
    });
    // The draft's repository as a URL the picker lists connections for ('' — templated or not a repository: the ARN field).
    const codestarSource = draftSource(generatedProps)?.type === 'codestar' ? draftSource(generatedProps) : null;
    const pickerGitUrl = codestarSource && typeof codestarSource.options.repo === 'string' ? codestarRepoGitUrl(codestarSource.options.repo) : '';
    // A draft of another repository starts its source choice over; without a picker there is no summary.
    useEffect(() => { setSourcePick({ type: 'codestar', connectionArn: '' }); }, [pickerGitUrl]);
    useEffect(() => { if (!pickerGitUrl) onSourceSummaryChange?.(null); }, [pickerGitUrl, onSourceSummaryChange]);
    const draft = generating ? null : withOverrides();
    useReportDraftName(onDraftChange, draftNameOf(draft, projectError));
    // Referenced plugins the org lacks (the stream's proposal) and the draft still uses.
    const tabProblems = missingPluginProblems(draft, plugins.missingPlugins);
    useReportCheckDraft(onCheckDraft, draft ? { props: draft, description: generatedDescription || undefined, generatorWarnings: validationWarnings, tabProblems } : null);
    useEffect(() => { onDirtyChange?.(!!generatedProps || generating || !!prompt.trim()); }, [generatedProps, generating, prompt, onDirtyChange]);
    const editJson = () => {
      const current = withOverrides();
      if (current) onEditJson?.(generated.editJson(current));
    };
    // What became of each generated draft (the AI usage report's acceptance rate).
    const draftOutcome = useAiDraftOutcome();

    useImperativeHandle(ref, () => ({
      getProps: async (): Promise<BuilderProps | null> => {
        const props = withOverrides();
        if (!props) {
          setError('Generate a configuration first using the button above.');
          return null;
        }
        // The project is checked as it is typed; Create waits for a valid one
        // (the generated draft may have none — registering, deploying and
        // running the pipeline all need it).
        if (!props.project?.trim()) {
          setError('Enter a project name in the review below before creating.');
          return null;
        }
        if (projectError) {
          setError(projectError);
          return null;
        }
        return props;
      },
      getDescription: () => generatedDescription,
      getKeywords: () => generatedKeywords,
      markAccepted: () => draftOutcome.accepted(draftContent()),
    }));

    // Set on unmount (e.g. the create modal closes mid-generation) so the async
    // stream loop stops consuming + stops calling setState on a dead component.
    const cancelledRef = useUnmountedRef();

    // The last run produced no draft and the one before it was put back.
    const [keptPrevious, setKeptPrevious] = useState(false);
    const keepPrevious = (before: DraftSnapshot | null) => {
      if (!before) return;
      generated.restore(before);
      setKeptPrevious(true);
    };
    // A regeneration over a draft edited in the review asks first.
    const [confirmRegenerate, setConfirmRegenerate] = useState(false);
    const handleGenerate = () => { if (generated.edited) setConfirmRegenerate(true); else void runGenerate(); };

    const runGenerate = async () => {
      if (!prompt.trim()) {
        setError('Please describe the pipeline you want to generate.');
        return;
      }
      if (!ai.ready) {
        setError(ai.missing ?? 'Choose an AI provider and model.');
        return;
      }

      // What the run replaces, put back if it produces no draft.
      const before = generated.snapshot();
      let produced = false;
      setKeptPrevious(false);
      generated.reset();

      await generate<GeneratedDraftResult>({
        stream: (signal) => api.streamPipelineFromPrompt(prompt.trim(), ai.selectedProvider, ai.selectedModel, { ...ai.credentials, signal }),
        cancelledRef,
        onPartial: generated.onPartial,
        onEvent: plugins.onEvent,
        onDone: (data) => {
          produced = true;
          // The previous draft's proposal goes with it; this draft's follows `done`.
          plugins.reset();
          generated.accept(data, 'generate');
          draftOutcome.offered('pipeline-generate', data.props, data.draftId);
        },
        onSettled: () => { if (!produced) keepPrevious(before); },
      });
    };

    /** Refine the draft (previousConfig = the draft); the Source connection is kept. */
    const handleRefine = async (instruction: string) => {
      const current = withOverrides();
      if (!current || !instruction.trim()) return;
      const before = generated.snapshot();
      let produced = false;
      setKeptPrevious(false);
      await generate<GeneratedDraftResult>({
        stream: (signal) => refineStream(ai, instruction.trim(), current, signal),
        cancelledRef,
        onEvent: plugins.onEvent,
        onDone: (data) => {
          produced = true;
          // The proposal was for the draft this one replaces; the new draft's
          // missing-plugins event (if it references any) follows `done`.
          plugins.reset();
          generated.accept(data, 'refine');
          // The refined draft is a new draft: the one it replaces is reported
          // discarded and its outcome is reported under its own id.
          draftOutcome.offered('pipeline-generate', data.props, data.draftId);
        },
        onSettled: () => { if (!produced) keepPrevious(before); },
      });
    };

    if (ai.loading) {
      return (
        <div className="flex items-center justify-center py-12">
          <LoadingSpinner size="md" className="mr-3" />
          <span className="text-sm text-fg-muted">Loading AI providers...</span>
        </div>
      );
    }

    return (
      <div className="space-y-4">
        <AiProviderModelPicker ai={ai} disabled={disabled || generating} />

        {/* Prompt Input */}
        <div>
          <label className="label" htmlFor={`${uid}-describe-your-pipeline`}>Describe your pipeline</label>
          <Textarea
            id={`${uid}-describe-your-pipeline`}
            value={prompt}
            onChange={(e) => { setPrompt(e.target.value); setError(null); }}
            placeholder={'Example: "A CI/CD pipeline for a Node.js API: install deps, run unit tests, build a Docker image, then deploy to staging on the main branch."'}
            rows={4}
            className="text-sm"
            disabled={disabled || generating}
            maxLength={AI_MAX_PROMPT_LENGTH}
          />
          <div className="flex items-center justify-between mt-2">
            <p className="text-xs text-fg-muted">
              {prompt.length}/{AI_MAX_PROMPT_LENGTH} characters
            </p>
            <Button
              onClick={handleGenerate}
              disabled={disabled || generating || ai.aiDisabled || !ai.ready || quotaBlocked || !prompt.trim()}
            >
              {generating ? (
                <>
                  <LoadingSpinner size="sm" className="mr-2" label={null} />
                  Generating...
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4 mr-2" />
                  Generate from prompt
                </>
              )}
            </Button>
          </div>
          {!ai.aiDisabled && <AIQuotaHint quota={quota} keySource={keySource} className="mt-2" />}
        </div>

        {generating && !previewJson && (
          <GenerationProgress title="Generating pipeline configuration..." detail={stageProgress(stageCount)} />
        )}

        {/* Error */}
        {/* After a failed generation the error is the ONE panel, with Regenerate. */}
        <ErrorAlert
          message={error || ai.error}
          onRetry={failed && error && !disabled && !generating && !ai.aiDisabled && ai.ready && !quotaBlocked && prompt.trim() ? handleGenerate : undefined}
          retryLabel="Regenerate"
        />

        <GeneratedConfigReview
          generatedProps={generatedProps}
          draft={draft}
          previewJson={previewJson}
          generating={generating}
          disabled={disabled}
          projectOverride={projectOverride}
          setProjectOverride={setProjectOverride}
          organization={organization}
          onPluginChange={onPluginChange}
          onRemoveStep={onRemoveStep}
          onRemoveStage={onRemoveStage}
          removal={removal}
          onUndoRemoval={undoRemoval}
          sourceConnection={draftSource(generatedProps)?.type === 'codestar' ? (
            pickerGitUrl ? (
              <SourceConnectionPicker
                key={pickerGitUrl}
                gitUrl={pickerGitUrl}
                deployTarget={deployTarget}
                value={sourcePick}
                onChange={setSourcePick}
                onSummaryChange={onSourceSummaryChange}
                disabled={disabled || generating}
              />
            ) : (
              <ConnectionArnField
                label="Source connection *"
                value={sourcePick.type === 'codestar' ? sourcePick.connectionArn : ''}
                onChange={(connectionArn) => setSourcePick({ type: 'codestar', connectionArn })}
                disabled={disabled || generating}
              />
            )
          ) : undefined}
          check={check}
          generatorWarnings={validationWarnings}
          tabProblems={tabProblems}
          incomplete={incomplete}
          keptPrevious={keptPrevious}
          onRegenerate={handleGenerate}
          onEditJson={editJson}
          onRefine={(instruction) => { void handleRefine(instruction); }}
          aiBlocked={ai.aiDisabled || !ai.ready || quotaBlocked}
          regenerateHint="or refine your prompt and regenerate."
        >
          <MissingPluginsReview
            checking={plugins.checkingPlugins}
            proposal={plugins.missingPlugins}
            status={plugins.pluginStatus}
            creating={plugins.creating}
            disabled={disabled || generating}
            canCreate={can('plugins:write')}
            onConfirm={(names) => { void plugins.confirm(names); }}
          />
        </GeneratedConfigReview>
        {generatedProps && <AIServedBy servedBy={servedBy} usage={usage} />}
        {confirmRegenerate && (
          <ReplaceDraftDialog
            onConfirm={() => { setConfirmRegenerate(false); void runGenerate(); }}
            onCancel={() => setConfirmRegenerate(false)}
          >
            Regenerating replaces this draft with a new one, and the changes you made to it here — plugins swapped, steps removed, the project name — go with it.
          </ReplaceDraftDialog>
        )}
      </div>
    );
  },
);

PromptGenerateTab.displayName = 'PromptGenerateTab';
export default PromptGenerateTab;
