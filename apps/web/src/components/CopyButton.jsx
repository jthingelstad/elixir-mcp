import { useState } from "react";
import { Icon, useFlash } from "@elixir-mcp/ui";

/** Confirm the actual write. Keep the fallback in the same panel as the
 * original value, so closing a private link also removes its copy field. */
export function CopyButton({
  text,
  label = "Copy",
  className = "btn btn--sm",
  accessibleLabel = label,
  onCopied,
  icon = true,
}) {
  const [copied, flash] = useFlash();
  const [fallback, setFallback] = useState(false);
  const [busy, setBusy] = useState(false);
  async function copy() {
    setBusy(true);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      setFallback(true);
      return;
    } finally {
      setBusy(false);
    }
    setFallback(false);
    flash();
    onCopied?.();
  }
  const done = copied && !fallback;
  return (
    <>
      <button
        type="button"
        className={className}
        aria-label={done ? "Copied" : accessibleLabel}
        disabled={busy}
        onClick={copy}
      >
        {icon && <Icon name={done ? "check" : "copy"} size={14} />}
        {done ? "Copied" : label}
      </button>
      {fallback && (
        <label className="hint">
          <span role="status">Select the text and copy it.</span>
          <input
            aria-label={accessibleLabel + " manually"}
            readOnly
            value={text}
            onFocus={(event) => event.target.select()}
          />
        </label>
      )}
    </>
  );
}
