// One stroke weight (1.5 at 16px) for every icon; they take the text color.
const svg = { width: 16, height: 16, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

export const PlusIcon = () => (
  <svg {...svg}>
    <path d="M8 3v10M3 8h10" />
  </svg>
);

// Lucide "settings" (ISC license), drawn on its 24 grid; stroke 2.25 renders as 1.5 at 16px like the others.
export const GearIcon = () => (
  <svg {...svg} viewBox="0 0 24 24" strokeWidth={2.25}>
    <path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

export const BackIcon = () => (
  <svg {...svg}>
    <path d="M10 3.5 5.5 8l4.5 4.5" />
  </svg>
);

export const SyncIcon = () => (
  <svg {...svg} width={13} height={13}>
    <path d="M13 6.5A5 5 0 0 0 3.6 5M3 9.5A5 5 0 0 0 12.4 11M3.5 2.5V5H6M12.5 13.5V11H10" />
  </svg>
);

export const WarnIcon = () => (
  <svg {...svg} width={14} height={14} className="warn-icon">
    <path d="M8 2 14.5 13.5h-13z" />
    <path d="M8 6.5v3.2M8 11.6v.1" />
  </svg>
);

// Lucide "check" and "trash-2" (ISC license), on their 24 grid like GearIcon.
export const CheckIcon = () => (
  <svg {...svg} viewBox="0 0 24 24" strokeWidth={2.25}>
    <path d="M20 6 9 17l-5-5" />
  </svg>
);

export const TrashIcon = () => (
  <svg {...svg} viewBox="0 0 24 24" strokeWidth={2.25}>
    <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M10 11v6M14 11v6" />
  </svg>
);

// Lucide "circle-alert" (ISC license), on its 24 grid like CheckIcon.
export const NoteIcon = () => (
  <svg {...svg} width={14} height={14} viewBox="0 0 24 24" strokeWidth={2.25}>
    <circle cx="12" cy="12" r="10" />
    <path d="M12 8v4M12 16h.01" />
  </svg>
);

// Lucide "ellipsis" (ISC license), on its 24 grid like CheckIcon.
export const MoreIcon = () => (
  <svg {...svg} viewBox="0 0 24 24" strokeWidth={2.25}>
    <circle cx="12" cy="12" r="1" />
    <circle cx="19" cy="12" r="1" />
    <circle cx="5" cy="12" r="1" />
  </svg>
);

// Lucide "chevron-down" (ISC license), on its 24 grid like CheckIcon.
export const ChevronDownIcon = () => (
  <svg {...svg} viewBox="0 0 24 24" strokeWidth={2.25}>
    <path d="m6 9 6 6 6-6" />
  </svg>
);

// Lucide circle-x, circle-check, triangle-alert and bell (ISC license) on the 24 grid, like GearIcon.
const lucide = { ...svg, viewBox: "0 0 24 24", strokeWidth: 2.25 } as const;
export const CircleXIcon = () => (
  <svg {...lucide}>
    <circle cx="12" cy="12" r="10" />
    <path d="m15 9-6 6" />
    <path d="m9 9 6 6" />
  </svg>
);
export const CircleCheckIcon = () => (
  <svg {...lucide}>
    <circle cx="12" cy="12" r="10" />
    <path d="m9 12 2 2 4-4" />
  </svg>
);
export const TriangleAlertIcon = () => (
  <svg {...lucide}>
    <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
    <path d="M12 9v4" />
    <path d="M12 17h.01" />
  </svg>
);
export const BellIcon = () => (
  <svg {...lucide}>
    <path d="M10.268 21a2 2 0 0 0 3.464 0" />
    <path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326" />
  </svg>
);
