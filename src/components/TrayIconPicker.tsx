import { useEffect, useId, useRef, useState } from "react";
import { trayIcons } from "../api";
import type { TrayIcon, TrayPictures } from "../types";
import { CheckIcon, ChevronDownIcon } from "./icons";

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
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const [, name, hint] = CHOICES.find(([v]) => v === value) ?? CHOICES[0];

  useEffect(() => {
    trayIcons().then(setPictures, () => {});
  }, []);

  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    const away = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const blur = () => setOpen(false);
    document.addEventListener("pointerdown", away);
    window.addEventListener("blur", blur);
    return () => {
      document.removeEventListener("pointerdown", away);
      window.removeEventListener("blur", blur);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    btn.current?.focus();
  };

  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
      return;
    }
    // Focus returns to the button first, so Tab goes on from there.
    if (e.key === "Tab") return close();
    const list = Array.from(e.currentTarget.querySelectorAll<HTMLElement>("button"));
    const at = list.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: (at + 1) % list.length, ArrowUp: (at - 1 + list.length) % list.length, Home: 0, End: list.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    list[to].focus();
  };

  return (
    <div className="row wrap">
      <span id={`${id}-label`}>{label}</span>
      <div className="tray-pick" ref={root}>
        <button ref={btn} type="button" className="btn" aria-haspopup="menu" aria-expanded={open} aria-labelledby={`${id}-label ${id}-name`} aria-describedby={`${id}-hint`} onClick={() => setOpen(!open)}>
          <span id={`${id}-name`} className={pictures ? "sr-only" : undefined}>{name}</span>
          <Strip pictures={pictures?.[value]} />
          <ChevronDownIcon />
        </button>
        {open && (
          <div className="tray-menu" role="menu" aria-labelledby={`${id}-label`} onKeyDown={onKey}>
            {CHOICES.map(([v, title]) => (
              <button
                key={v}
                type="button"
                className="mm-item"
                role="menuitemradio"
                aria-checked={v === value}
                onClick={() => {
                  if (v !== value) onPick(v);
                  close();
                }}
              >
                <span className="mm-mark">{v === value && <CheckIcon />}</span>
                <span className="mm-label">{title}</span>
                <Strip pictures={pictures?.[v]} />
              </button>
            ))}
          </div>
        )}
      </div>
      <span className="hint" id={`${id}-hint`}>{hint}</span>
    </div>
  );
}
