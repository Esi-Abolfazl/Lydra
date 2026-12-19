// One stroke weight (1.5 at 16px) for every icon; they take the text color.
const svg = { width: 16, height: 16, viewBox: "0 0 16 16", fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;

export const PlusIcon = () => (
  <svg {...svg}>
    <path d="M8 3v10M3 8h10" />
  </svg>
);

export const GearIcon = () => (
  <svg {...svg}>
    <circle cx="8" cy="8" r="2.2" />
    <path d="M8 1.8v1.6M8 12.6v1.6M14.2 8h-1.6M3.4 8H1.8M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1M12.4 12.4l-1.1-1.1M4.7 4.7 3.6 3.6" />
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
