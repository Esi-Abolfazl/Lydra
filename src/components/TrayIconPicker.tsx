import { useEffect, useId, useRef, useState } from "react";
import { trayIcons } from "../api";
import type { TrayIcon, TrayPictures } from "../types";
import { CheckIcon, ChevronDownIcon } from "./icons";
import Menu from "./Menu";

const CHOICES: ReadonlyArray<readonly [TrayIcon, string, string]> = [
  ["dragons", "Two dragons", "Tall dragon: 5-hour limit. Short dragon: weekly limits."],
  ["tile", "App tile", "Fills up with your highest limit."],
  ["border", "Border", "Closes as your highest limit fills up."],
];

/** One look in its states: calm, warning, nearly full, sync failed. */
function Strip({ pictures }: { pictures?: TrayPictures[TrayIcon] }) {
  return (
    <span className="tray-strip" aria-hidden="true">
      {pictures?.map(({ svg, template }, i) => {
        const src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
        // macOS paints a template icon in the menu bar's text color; a mask does the same here.
        return template ? <i key={i} style={{ maskImage: `url("${src}")` }} /> : <img key={i} src={src} alt="" />;
      })}
    </span>
  );
}

/** Settings row: a drop-down that shows the icon in its states, like Qanary's menu bar picker. */
export default function TrayIconPicker({ label, value, onPick }: { label: string; value: TrayIcon; onPick: (v: TrayIcon) => void }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  // Without the pictures the names still tell the choices apart.
  const [pictures, setPictures] = useState<TrayPictures | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const [, name, hint] = CHOICES.find(([v]) => v === value) ?? CHOICES[0];

  useEffect(() => {
    trayIcons().then(setPictures, () => {});
  }, []);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) btn.current?.focus();
  };

  return (
    <div className="row wrap">
      <span id={`${id}-label`}>{label}</span>
      <div className="tray-pick">
        <button ref={btn} type="button" className="btn" aria-haspopup="menu" aria-expanded={open} aria-labelledby={`${id}-label ${id}-name`} aria-describedby={`${id}-hint`} onClick={() => setOpen(!open)}>
          <span id={`${id}-name`} className={pictures ? "sr-only" : undefined}>{name}</span>
          <Strip pictures={pictures?.[value]} />
          <ChevronDownIcon />
        </button>
        {open && (
          <Menu anchor={btn} onClose={close} className="tray-menu" labelledBy={`${id}-label`} initial='[aria-checked="true"]'>
            {CHOICES.map(([v, title]) => (
              <button
                key={v}
                type="button"
                className="mm-item"
                role="menuitemradio"
                aria-checked={v === value}
                onClick={() => {
                  if (v !== value) onPick(v);
                  close(true);
                }}
              >
                <span className="mm-mark">{v === value && <CheckIcon />}</span>
                <span className="mm-label">{title}</span>
                <Strip pictures={pictures?.[v]} />
              </button>
            ))}
          </Menu>
        )}
      </div>
      <span className="hint" id={`${id}-hint`}>{hint}</span>
    </div>
  );
}
