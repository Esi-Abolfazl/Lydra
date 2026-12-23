import { useState } from "react";
import { useDirty } from "./Discard";

interface Props {
  /** Names of the accounts that exist (the uniqueness check; the backend decides in the end). */
  names: string[];
  /** Resolves to an error line, or null when the account was added. */
  onAdd: (name: string) => Promise<string | null>;
  onDone: () => void;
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

export default function AddAccount({ names, onAdd, onDone }: Props) {
  const [name, setName] = useState("");
  const [backendError, setBackendError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const root = useDirty<HTMLElement>(name.trim() !== "");
  const problem = nameProblem(name, names);
  const canSave = name.trim() !== "" && !problem && !saving;

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    const err = await onAdd(name.trim());
    setSaving(false);
    setBackendError(err);
    if (!err) onDone();
  };

  return (
    <section ref={root} className="tile add" aria-label="Add account">
      <div className="editor">
        <input
          type="text"
          aria-label="Name"
          placeholder="Name"
          autoFocus
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setBackendError(null);
          }}
          onKeyDown={(e) => e.key === "Enter" && void save()}
        />
        {(problem || backendError) && (
          <p className="note" role="alert">
            {problem ?? backendError}
          </p>
        )}
        <div className="actions">
          <button type="button" className="quiet" data-cancel="form" onClick={onDone}>Cancel</button>
          <button type="button" className="btn" disabled={!canSave} onClick={() => void save()}>Add</button>
        </div>
      </div>
    </section>
  );
}
