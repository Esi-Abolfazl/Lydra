import { useId, useState } from "react";
import type { AccountKind } from "../types";
import { useDirty } from "./Discard";
import { Pane } from "./TwoPane";
import { useMounted } from "./Views";

interface Props {
  /** Names of the accounts that exist (the uniqueness check; the backend decides in the end). */
  names: string[];
  /** No account uses Claude's own folder, so this one can. */
  defaultFree?: boolean;
  /** No Antigravity account uses the default `agy` home folder yet, so this one can. */
  defaultAntigravityFree?: boolean;
  /** Resolves to an error line, or null when the account was added. */
  onAdd: (name: string, defaultFolder: boolean, kind?: AccountKind) => Promise<string | null>;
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

export default function AddAccount({ names, defaultFree = false, defaultAntigravityFree = false, onAdd, onDone, onStray }: Props) {
  const mounted = useMounted();
  const hint = useId();
  const [kind, setKind] = useState<AccountKind>("claude");
  const [name, setName] = useState("");
  const [backendError, setBackendError] = useState<string | null>(null);
  const [ownFolder, setOwnFolder] = useState(names.length === 0);
  const [ownAntigravity, setOwnAntigravity] = useState(true);
  const folderHint = useId();
  const [saving, setSaving] = useState(false);
  const root = useDirty<HTMLElement>(name.trim() !== "");
  const errorId = useId();
  // While it saves, the new account is already on the list: its own name is no problem.
  const problem = saving ? null : nameProblem(name, names);
  const canSave = name.trim() !== "" && !problem && !saving;

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    const err = kind === "gemini"
      ? await onAdd(name.trim(), false, "gemini")
      : kind === "antigravity"
        ? await onAdd(name.trim(), defaultAntigravityFree && ownAntigravity, "antigravity")
        : await onAdd(name.trim(), defaultFree && ownFolder);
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
          <div className="field">
            <span>Tool</span>
            <div className="segments" role="group" aria-label="Account tool">
              <button type="button" aria-pressed={kind === "claude"} disabled={saving} onClick={() => { setKind("claude"); setBackendError(null); }}>Claude</button>
              <button type="button" aria-pressed={kind === "antigravity"} disabled={saving} onClick={() => { setKind("antigravity"); setBackendError(null); }}>Antigravity</button>
              <button type="button" aria-pressed={kind === "gemini"} disabled={saving} onClick={() => { setKind("gemini"); setBackendError(null); }}>Gemini CLI</button>
            </div>
          </div>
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
          <p className="hint dim" id={hint}>
            {kind === "gemini"
              ? "Up to 32 characters. Opens in Terminal with its own isolated GEMINI_CLI_HOME folder."
              : kind === "antigravity"
                ? "Up to 32 characters. Opens agy in Terminal and reads 5-hour and weekly limits via agy usage."
                : "Up to 32 characters. You sign in inside Claude."}
          </p>
          {kind === "claude" && defaultFree && (
            <div>
              <label className="check-row">
                <input type="checkbox" checked={ownFolder} disabled={saving} aria-describedby={folderHint} onChange={(e) => setOwnFolder(e.target.checked)} />
                <span>Use the Claude you open without Lydra</span>
              </label>
              <p className="hint dim" id={folderHint}>It keeps the sign-in and sessions it already has.</p>
            </div>
          )}
          {kind === "antigravity" && defaultAntigravityFree && (
            <div>
              <label className="check-row">
                <input type="checkbox" checked={ownAntigravity} disabled={saving} aria-describedby={folderHint} onChange={(e) => setOwnAntigravity(e.target.checked)} />
                <span>Use your default Antigravity (agy) account</span>
              </label>
              <p className="hint dim" id={folderHint}>Reads 5-hour and weekly quota from your default agy sign-in. Uncheck for a separate isolated account.</p>
            </div>
          )}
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
