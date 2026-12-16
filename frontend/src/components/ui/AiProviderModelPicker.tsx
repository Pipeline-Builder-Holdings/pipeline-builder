import { ChevronDown, ChevronUp } from 'lucide-react';
import { RetryError } from '@/components/ui/RetryError';
import { InfoAlert } from '@/components/ui/InfoAlert';
import { FormField } from '@/components/ui/FormField';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { AIDisabledNotice } from '@/components/ui/AIServedBy';
import { acceptsApiKey, getProviderSourceLabel, isBedrockByok } from '@/lib/ai-constants';
import type { UseAIProvidersResult } from '@/hooks/useAIProviders';

/** Props for the {@link AiProviderModelPicker} component. */
interface AiProviderModelPickerProps {
  /** Provider/model selection state from the {@link useAIProviders} hook. */
  ai: UseAIProvidersResult;
  /** Whether the picker inputs should be disabled. */
  disabled?: boolean;
  /**
   * Leave out the "no Platform model default" notice — for a consumer that
   * already says it (Ask's conversation hint), so it is not shown twice.
   */
  hideNotice?: boolean;
}

/** The placeholder while nothing is chosen (no Platform model default). */
const CHOOSE_PROVIDER_LABEL = 'Choose an AI provider';

/**
 * Shared provider/model selector, used by every AI surface (prompt, Git URL,
 * plugin, Ask) to keep the picker identical.
 *
 * Renders a Provider `<Select>` — "Platform model — default" first while it is
 * available, then the providers marked "Org key" (a Bedrock key with its
 * region, "Org key · us-east-1"), then the rest marked "key required" —
 * and a Model `<Select>`. With no Platform model default it starts on the
 * "Choose an AI provider" placeholder and says why (the window's message).
 *
 * Below it: the Platform model says it needs no key; a BYOK provider shows its
 * key field (open, and required, without an org key), and Amazon Bedrock adds
 * a Region select (the model's profiles) and checks the key is a long-term one.
 * What is still missing is said under the fields, and every consumer disables
 * its Generate / Send / Regenerate on `!ai.ready`.
 *
 * While the organization's AI switch is off it renders the locked notice INSTEAD
 * of the picker — every consumer then also disables its generate button on
 * `ai.aiDisabled`, so there is no control left that can only fail.
 */
export function AiProviderModelPicker({ ai, disabled, hideNotice }: AiProviderModelPickerProps) {
  if (ai.aiDisabled) return <AIDisabledNotice />;
  const current = ai.providers.find((p) => p.id === ai.selectedProvider);
  const providerName = current?.name;
  const modelName = ai.currentModels.find((m) => m.id === ai.selectedModel)?.name;
  const bedrock = isBedrockByok(ai.selectedProvider);
  const keyTyped = !!ai.customApiKey.trim();
  return (
    <>
      {/* A provider-fetch failure must not read as the plausible-looking "no
          providers configured" empty state. Shown here (not in each of the
          tabs) so every consumer of the hook reports it identically. Retry
          for a failed AND a partial read: a transient 502 on /providers lands
          as the partial case, and is otherwise stuck until a reload. */}
      {ai.error && <RetryError message={ai.error} onRetry={ai.refetch} className="mb-4" />}
      {/* No Platform model default: why, and that a provider must be chosen. */}
      {!hideNotice && ai.platformNotice && !ai.selectedProvider && <InfoAlert message={ai.platformNotice} className="mb-4" />}
      {/* One column on a phone: two selects of long provider/model names
          side by side at 390px truncate both. */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <FormField label="Provider">
          <Select
            value={ai.selectedProvider}
            onChange={(e) => ai.setSelectedProvider(e.target.value)}
            disabled={disabled}
          >
            {!ai.selectedProvider && <option value="" disabled>{CHOOSE_PROVIDER_LABEL}</option>}
            {ai.providers.map((p) => (
              <option key={p.id} value={p.id} disabled={!!p.unavailable}>
                {p.name} — {getProviderSourceLabel(p)}
              </option>
            ))}
          </Select>
        </FormField>
        <FormField label="Model">
          <Select
            value={ai.selectedModel}
            onChange={(e) => ai.setSelectedModel(e.target.value)}
            disabled={disabled || !ai.selectedProvider}
          >
            {ai.currentModels.map((m) => (
              <option key={m.id} value={m.id}>{m.name}</option>
            ))}
          </Select>
        </FormField>
      </div>

      {current?.source === 'platform' ? (
        // The Platform model never takes a key: a field here would take one that
        // is ignored — or forwarded to an endpoint it was never meant for.
        <p className="text-xs text-fg-muted">
          {`Runs on this platform's own model (${['Amazon Bedrock', modelName].filter(Boolean).join(' · ')}) — no key needed.`}
        </p>
      ) : current && acceptsApiKey(current.id) ? (
        <div>
          {current.source === 'org' && (
            <button
              type="button"
              onClick={() => ai.setShowKeyOverride(!ai.showKeyOverride)}
              aria-expanded={ai.showKeyOverride}
              className="flex items-center text-xs text-fg-muted hover:text-fg"
            >
              {ai.showKeyOverride ? <ChevronUp className="w-3 h-3 mr-1" /> : <ChevronDown className="w-3 h-3 mr-1" />}
              Use a different API key
            </button>
          )}
          {current.source === 'org' && !ai.showKeyOverride && (
            <p className="text-xs text-fg-subtle mt-1">
              {`Uses your organization's saved ${current.name} key${bedrock && current.orgRegion ? ` (${current.orgRegion})` : ''}.`}
            </p>
          )}
          {(current.source === 'none' || ai.showKeyOverride) && (
            <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Input
                type="password"
                autoComplete="off"
                aria-label={providerName ? `API key for ${providerName}` : 'API key'}
                value={ai.customApiKey}
                onChange={(e) => ai.setCustomApiKey(e.target.value)}
                placeholder={current.source === 'org' ? 'Leave empty to use the organization key' : bedrock ? 'Long-term key (ABSK…)' : 'Enter API key for this provider'}
                className={bedrock ? 'text-sm' : 'text-sm sm:col-span-2'}
                disabled={disabled}
              />
              {bedrock && (current.source === 'none' || keyTyped) && (
                <Select
                  aria-label={`Region for ${providerName}`}
                  value={ai.providerRegion}
                  onChange={(e) => ai.setProviderRegion(e.target.value)}
                  disabled={disabled}
                >
                  <option value="" disabled>Choose a region</option>
                  {ai.regionOptions.map((r) => <option key={r} value={r}>{r}</option>)}
                </Select>
              )}
            </div>
          )}
        </div>
      ) : null}

      {/* What is still missing — said before the click, not after a refusal. */}
      {ai.missing && ai.selectedProvider && (
        <p className="text-xs text-fg-subtle" role="status">{ai.missing}</p>
      )}
    </>
  );
}
