import { useId, useState } from "react";
import { useDirty } from "./Discard";
import { useMounted } from "./Views";
import { labelOk, PALETTE, textOn } from "../format";
import type { AccountStatus } from "../types";
import { CheckIcon } from "./icons";
import { Pane } from "./TwoPane";

interface Props {
  a: AccountStatus;
  onSave: (color: string, label: string) => Promise<string | null>;
  onDone: () => void;
  /** A save error that ended after the form left the screen. */
  onStray?: (text: string) => void;
}

export default function FrameEditor({ a, onSave, onDone, onStray }: Props) {
  const mounted = useMounted();
  const hint = useId();
  const [label, setLabel] = useState(a.label);
  const [color, setColor] = useState(a.color.toLowerCase());
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const valid = labelOk(label);
  const root = useDirty<HTMLDivElement>(label !== a.label || color !== a.color.toLowerCase());

  const save = async () => {
    if (!valid || saving) return;
    setSaving(true);
    const err = await onSave(color, label);
    if (!mounted.current) {
      if (err) onStray?.(err);
      return;
    }
    setSaving(false);
    setError(err);
    if (!err) onDone();
  };

  return (
    <div ref={root} className="pane-form">
      <Pane
        action={
          <>
            <button type="button" className="btn" data-cancel="form" disabled={saving} onClick={onDone}>Cancel</button>
            <button type="button" className="btn primary" disabled={!valid} aria-disabled={saving || undefined} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</button>
          </>
        }
      >
        <div className="editor">
          <h3>Label and color</h3>
          <label className="field">
            Label
            <input type="text" autoFocus readOnly={saving} value={label} aria-invalid={!valid} aria-describedby={valid ? undefined : hint} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void save(); } }} />
          </label>
          {!valid && <p className="hot-text field-hint" id={hint}>Up to 16 characters, no : or ,</p>}
          <div className="swatches" role="group" aria-label="Color">
            {PALETTE.map(([name, hex]) => (
              <button key={hex} type="button" className="swatch" aria-label={name} title={name} aria-pressed={color === hex} style={{ background: hex, color: textOn(hex) }} aria-disabled={saving || undefined} onClick={() => { if (!saving) setColor(hex); }}>
                {color === hex && <CheckIcon />}
              </button>
            ))}
          </div>
          {error && <p className="error" role="alert">{error}</p>}
        </div>
      </Pane>
    </div>
  );
}
