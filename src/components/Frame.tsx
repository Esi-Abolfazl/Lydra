// The window frame: the places, the sidebar that lists them, and the toolbar menu that replaces it below 900 px.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { badgeText } from "../hub";
import Menu from "./Menu";
import { useRoving } from "./useRoving";
import {
  AccountsIcon, BellIcon, ChannelsIcon, ChevronDownIcon, CircleXIcon, GearIcon, JobsIcon, MachinesIcon, NeedsYouIcon, SessionsIcon,
} from "./icons";

export type Place = "accounts" | "needs" | "notifications" | "jobs" | "sessions" | "channels" | "machines" | "settings";

/** In sidebar order, which is also Command 1 to 7. Settings sits apart at the bottom. */
export const PLACES: [Exclude<Place, "settings">, string, () => ReactNode][] = [
  ["accounts", "Accounts", AccountsIcon],
  ["needs", "Needs You", NeedsYouIcon],
  ["notifications", "Notifications", BellIcon],
  ["jobs", "Jobs", JobsIcon],
  ["sessions", "Sessions", SessionsIcon],
  ["channels", "Channels", ChannelsIcon],
  ["machines", "Machines", MachinesIcon],
];
export const placeLabel = (p: Place) => PLACES.find(([id]) => id === p)?.[1] ?? "Settings";

export interface Marks {
  /** Items in Needs You. */
  needs: number;
  /** Places with something in Needs You. */
  dots: ReadonlySet<Place>;
  unread: number;
  /** An unread failed run or error notice. */
  unreadError: boolean;
}

export type Layout = "wide" | "mid" | "narrow";
const layoutOf = (w: number): Layout => (w >= 900 ? "wide" : w >= 680 ? "mid" : "narrow");

export function useLayout(): Layout {
  const [l, set] = useState(() => layoutOf(window.innerWidth));
  useEffect(() => {
    const on = () => set(layoutOf(window.innerWidth));
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return l;
}

/** The count, the number or the dot beside a place. */
function Mark({ place, marks }: { place: Place; marks: Marks }) {
  if (place === "needs") return marks.needs > 0 && <><span className="sr-only">, </span><span className="count">{badgeText(marks.needs)}</span></>;
  if (place === "notifications")
    return marks.unread > 0 && (
      <span className="unread">
        {marks.unreadError && <span className="bad" role="img" aria-label="includes an error"><CircleXIcon /></span>}
        <span className="sr-only">, </span>{badgeText(marks.unread)}<span className="sr-only"> unread</span>
      </span>
    );
  return marks.dots.has(place) && <><span className="dot-mark" /><span className="sr-only">, needs you</span></>;
}

/** The brand mark: the three shapes of public/lydra-app-icon.svg in the text color. */
function BrandMark() {
  return (
    <svg className="brand-mark" viewBox="12 28 220 196" fill="currentColor" fillRule="evenodd" role="img" aria-label="Lydra">
      <path d="M121 31 C152 44 159 34 176 45 Q184 50 199 55 C204 57 201 70 196 69 C158 66 137 77 128 111 C121 140 118 155 94 166 C82 171 68 170 60 163 C74 168 90 159 96 146 C105 126 95 89 128 64 Q111 59 93 62 Q108 48 144 50 Q129 44 121 31Z M168.45 55a3.55 3.55 0 1 0 7.1 0a3.55 3.55 0 1 0 -7.1 0Z" />
      <path d="M153 92 C178 100 188 92 205 102 Q211 105 223 108 C229 110 225 122 221 122 C181 121 173 134 149 166 Q132 165 115 169 C137 154 137 130 162 115 Q154 114 142 108 Q156 106 174 106 Q160 102 153 92Z M194.6 110a3.4 3.4 0 1 0 6.8 0a3.4 3.4 0 1 0 -6.8 0Z" />
      <path d="M218 202 C183 176 140 171 104 179 C66 187 42 175 47 153 C52 132 85 134 76 153 C96 142 87 114 60 115 C36 115 15 135 15 160 C15 201 58 220 111 200 C152 184 184 188 218 202Z" />
    </svg>
  );
}

/** `rail`: icons only. Each name moves to the tooltip and stays for screen readers. */
export function Sidebar({ place, marks, onPlace, foot, rail }: { place: Place; marks: Marks; onPlace: (p: Place) => void; foot: ReactNode; rail: boolean }) {
  // A nav is no grid: the grid handler must not reach the DOM.
  const { onGridKeyDown: _grid, ...roving } = useRoving<HTMLElement>();
  const item = (id: Place, label: string, Icon: () => ReactNode) => (
    <button key={id} type="button" className="place" data-row title={rail ? label : undefined} aria-current={place === id ? "page" : undefined} onClick={() => onPlace(id)}>
      <Icon />
      <span className={rail ? "sr-only" : "ellipsis"}>{label}</span>
      <Mark place={id} marks={marks} />
    </button>
  );
  return (
    <aside className={`side${rail ? " rail" : ""}`}>
      {/* The window buttons fill the top of the rail. */}
      <div className="side-top" data-tauri-drag-region="deep">{!rail && <BrandMark />}</div>
      <nav aria-label="Places" {...roving}>
        {PLACES.map(([id, label, Icon]) => item(id, label, Icon))}
        <span className="sp-grow" />
        {foot}
        {item("settings", "Settings", GearIcon)}
      </nav>
    </aside>
  );
}

/** Below 900 px the toolbar title is a menu of every place. */
export function PlaceMenu({ place, marks, onPlace, restart, restarting }: { place: Place; marks: Marks; onPlace: (p: Place) => void; restart: (() => void) | null; restarting: boolean }) {
  const [open, setOpen] = useState(false);  const btn = useRef<HTMLButtonElement>(null);
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) btn.current?.focus();
  };
  const item = (id: Place, label: string, Icon: () => ReactNode) => (
    <button key={id} type="button" className="mm-item" role="menuitemradio" aria-checked={place === id} onClick={() => { close(true); onPlace(id); }}>
      <Icon />
      <span className="mm-label">{label}</span>
      <span className="mm-end"><Mark place={id} marks={marks} /></span>
    </button>
  );
  return (
    <>
      <button ref={btn} type="button" className="title-btn place-menu" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="ellipsis">{placeLabel(place)}</span>
        <ChevronDownIcon />
      </button>
      {open && (
        <Menu anchor={btn} onClose={close} align="start" className="places-menu" label="Places" initial='[aria-checked="true"]'>
          {PLACES.map(([id, label, Icon]) => item(id, label, Icon))}
          <div className="mm-sep" role="separator" />
          {restart && (
            <button type="button" className="mm-item" role="menuitem" aria-disabled={restarting || undefined} onClick={() => { if (restarting) return; close(true); restart(); }}>
              <span />
              <span className="mm-label">{restarting ? "Restarting…" : "Restart to update"}</span>
              <span />
            </button>
          )}
          {item("settings", "Settings", GearIcon)}
        </Menu>
      )}
    </>
  );
}
