import { useState } from "react";
import { useDirty } from "./Discard";
import { labelOk, PALETTE } from "../format";
import type { AccountStatus } from "../types";

interface Props {
  a: AccountStatus;
  onSave: (color: string, label: string) => Promise<string | null>;
  onDone: () => void;
}

export default function FrameEditor({ a, onSave, onDone }: Props) {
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
    setSaving(false);
    setError(err);
    if (!err) onDone();
  };

  return (
    <div ref={root} className="editor">
      <label>
        <span className="sr-only" style={{ position: "absolute", left: -9999 }}>Label</span>
        <input
          type="text"
          aria-label="Label"
          placeholder="Label"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && save()}
        />
      </label>
      <div className="swatches">
        {PALETTE.map(([name, hex]) => (
          <button
            key={hex}
            type="button"
            className="swatch"
            aria-label={name}
            aria-pressed={color === hex}
            style={{ background: hex }}
            onClick={() => setColor(hex)}
          />
        ))}
      </div>
      {!valid && <p className="note">Up to 16 characters, no : or ,</p>}
      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button type="button" className="quiet" data-cancel="form" onClick={onDone}>Cancel</button>
        <button type="button" className="btn" disabled={!valid || saving} onClick={save}>Save</button>
      </div>
    </div>
  );
}
