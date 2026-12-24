import { useId, useState } from "react";
import { useDirty } from "./Discard";
import { Pane } from "./TwoPane";
import { useMounted } from "./Views";

interface Props {
  /** Names of the accounts that exist (the uniqueness check; the backend decides in the end). */
  names: string[];
  /** Resolves to an error line, or null when the account was added. */
  onAdd: (name: string) => Promise<string | null>;
  onDone: () => void;
  /** An error that ended after the form left the screen. */
  onStray?: (name: string, text: string) => void;
}

const MAX_CHARS = 32;

/** The line for a name that cannot be saved, or null. The same rules and words as the backend. */
export function nameProblem(raw: string, names: string[]): string | null {
  const name = raw.trim();
  if (name === "") return null; // empty is not an error to show, only not saveable
  if (Array.from(name).length > MAX_CHARS) return `Use ${MAX_CHARS} characters or fewer.`;
  const lower = name.toLowerCase();
  if (names.some((n) => n.trim().toLowerCase() === lower)) return "An account with this name already exists.";
  return null;
}

export default function AddAccount({ names, onAdd, onDone, onStray }: Props) {
  const mounted = useMounted();
  const hint = useId();
  const [name, setName] = useState("");
  const [backendError, setBackendError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const root = useDirty<HTMLElement>(name.trim() !== "");
  const errorId = useId();
  // While it saves, the new account is already on the list: its own name is no problem.
  const problem = saving ? null : nameProblem(name, names);
  const canSave = name.trim() !== "" && !problem && !saving;

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    const err = await onAdd(name.trim());
    // A form that left the screen must not close the one that may be open now.
    if (!mounted.current) {
      if (err) onStray?.(name.trim(), `${name.trim()}: ${err}`);
      return;
    }
    if (!err) return onDone();
    setSaving(false);
    setBackendError(err);
  };

  return (
    <section ref={root} className="pane-form" aria-label="Add account">
      <Pane
        action={
          <>
            <button type="button" className="btn" data-cancel="form" disabled={saving} onClick={onDone}>Cancel</button>
            <button type="button" className="btn primary" disabled={!saving && !canSave} aria-disabled={saving || undefined} data-busy={saving || undefined} onClick={() => void save()}>{saving ? "Adding…" : "Add account"}</button>
          </>
        }
      >
        <div className="editor">
          <label className="field">
            Name
            <input
              type="text"
              autoFocus
              readOnly={saving}
              value={name}
              aria-invalid={problem != null}
              aria-describedby={problem || backendError ? `${hint} ${errorId}` : hint}
              onChange={(e) => {
                setName(e.target.value);
                setBackendError(null);
              }}
              // Unhandled, the same Enter would press the button that gets the focus next.
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void save(); } }}
            />
          </label>
          <p className="hint dim" id={hint}>Up to 32 characters. You sign in inside Claude.</p>
          {(problem || backendError) && (
            <p className="hot-text" id={errorId} role="alert">
              {problem ?? backendError}
            </p>
          )}
        </div>
      </Pane>
    </section>
  );
}
