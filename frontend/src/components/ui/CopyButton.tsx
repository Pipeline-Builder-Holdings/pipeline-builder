import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';
import { COPY_FEEDBACK_RESET_MS } from '@/lib/constants';
import { Button } from './Button';
import { COPY_STATE_VIEW } from './copy-state';

/**
 * Button that copies the given text to the clipboard and shows a brief "Copied" confirmation.
 * Shows a "Failed" indicator if the Clipboard API is unavailable (e.g. non-HTTPS context).
 */
export function CopyButton({ text }: { text: string }) {
  const { state, copy } = useCopyToClipboard(COPY_FEEDBACK_RESET_MS);
  const { Icon, iconClass, label } = COPY_STATE_VIEW[state];

  return (
    <Button variant="outline" size="xs" onClick={() => copy(text)} aria-label="Copy to clipboard">
      <Icon className={`w-3.5 h-3.5 mr-1 ${iconClass}`.trimEnd()} />
      {label}
    </Button>
  );
}
