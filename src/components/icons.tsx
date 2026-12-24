// Every icon in the app comes from Lucide through this file. Never draw one by hand: a hand-made gear twice read as a light/dark switch.
import {
  ArrowRight, Bell, Check, CheckCheck, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, CircleArrowUp, CircleCheck, CircleX, Clock, Ellipsis, Info,
  Monitor, PanelLeft, Plus, RefreshCw, Send, Settings, SquareTerminal, Trash2, TriangleAlert, UsersRound, X, type LucideIcon,
} from "lucide-react";

/** One line weight for every size: Lucide draws on a 24 grid, and the shown stroke is 1.5 px. They take the text color. */
const icon = (Icon: LucideIcon, size = 16, className?: string) => () =>
  <Icon size={size} strokeWidth={(1.5 * 24) / size} className={className} aria-hidden="true" />;

export const PlusIcon = icon(Plus);
export const GearIcon = icon(Settings);
export const BackIcon = icon(ChevronLeft);
export const SyncIcon = icon(RefreshCw, 14);
export const WarnIcon = icon(TriangleAlert, 14, "warn-icon");
export const CheckIcon = icon(Check);
export const CheckAllIcon = icon(CheckCheck);
export const XIcon = icon(X, 12);
export const TrashIcon = icon(Trash2);
export const NoteIcon = icon(Info, 14);
export const MoreIcon = icon(Ellipsis);
export const ChevronDownIcon = icon(ChevronDown);
export const ChevronRightIcon = icon(ChevronRight, 14);
export const ArrowRightIcon = icon(ArrowRight, 14);
export const CircleXIcon = icon(CircleX);
export const CircleCheckIcon = icon(CircleCheck);
export const TriangleAlertIcon = icon(TriangleAlert);
export const BellIcon = icon(Bell);
export const SidebarIcon = icon(PanelLeft);
export const UpdateIcon = icon(CircleArrowUp);

// Places in the sidebar.
export const AccountsIcon = icon(UsersRound);
export const NeedsYouIcon = icon(CircleAlert);
export const JobsIcon = icon(Clock);
export const SessionsIcon = icon(SquareTerminal);
export const ChannelsIcon = icon(Send);
export const MachinesIcon = icon(Monitor);
