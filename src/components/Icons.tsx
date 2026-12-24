import type { ReactNode } from 'react';

interface IconProps {
  children: ReactNode;
  className?: string;
}

function Icon({ children, className }: IconProps) {
  return (
    <svg
      className={`icon${className ? ` ${className}` : ''}`}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {children}
    </svg>
  );
}

export function PlusIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </Icon>
  );
}

export function ReloadIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M20 10a8 8 0 1 0-2 8" />
      <path d="M20 4v6h-6" />
    </Icon>
  );
}

export function BugIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M12 20v-9" />
      <path d="M14 7a4 4 0 0 1 4 4v3a6 6 0 0 1-12 0v-3a4 4 0 0 1 4-4z" />
      <path d="M14.12 3.88 16 2" />
      <path d="M21 21a4 4 0 0 0-3.81-4" />
      <path d="M21 5a4 4 0 0 1-3.55 3.97" />
      <path d="M22 13h-4" />
      <path d="M3 21a4 4 0 0 1 3.81-4" />
      <path d="M3 5a4 4 0 0 0 3.55 3.97" />
      <path d="M6 13H2" />
      <path d="m8 2 1.88 1.88" />
      <path d="M9 7.13V6a3 3 0 1 1 6 0v1.13" />
    </Icon>
  );
}

export function SettingsIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.09a2 2 0 0 1 1 1.74v.5a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.38a2 2 0 0 0-.73-2.73l-.15-.09a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </Icon>
  );
}

export function ChevronLeftIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="m15 18-6-6 6-6" />
    </Icon>
  );
}

export function ChevronRightIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="m9 18 6-6-6-6" />
    </Icon>
  );
}

export function ExternalLinkIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </Icon>
  );
}

export function BookmarkIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M6 3h12v18l-6-4-6 4z" />
    </Icon>
  );
}

export function CakeIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M4 11h16v10H4z" />
      <path d="M4 15c2 0 2 2 4 2s2-2 4-2 2 2 4 2 2-2 4-2" />
      <path d="M8 7v4" />
      <path d="M12 7v4" />
      <path d="M16 7v4" />
      <path d="M8 4v.01" />
      <path d="M12 4v.01" />
      <path d="M16 4v.01" />
    </Icon>
  );
}

export function ShareIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="m8.2 10.8 7.6-4.6" />
      <path d="m8.2 13.2 7.6 4.6" />
      <circle cx="18" cy="5" r="2.5" />
      <circle cx="6" cy="12" r="2.5" />
      <circle cx="18" cy="19" r="2.5" />
    </Icon>
  );
}

export function HistoryIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7v5l3 2" />
    </Icon>
  );
}

export function XIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </Icon>
  );
}

export function UserIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0 1 16 0" />
    </Icon>
  );
}

/** The eye of Show preview, and the struck-through eye of Hide preview (#48, as in the AGT Knowledge Base). */
export function EyeIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
      <circle cx="12" cy="12" r="3" />
    </Icon>
  );
}

export function EyeOffIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49" />
      <path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />
      <path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143" />
      <path d="m2 2 20 20" />
    </Icon>
  );
}

/** The Markdown guide link's page with lines (#48, as in the AGT Knowledge Base). */
export function GuideIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M6 2h9l5 5v15H6z" />
      <path d="M14 2v6h6" />
      <path d="M9 13h6M9 17h6" />
    </Icon>
  );
}

/** The editor bar's Insert image (#48 follow-up). */
export function ImagePlusIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M16 5h6" />
      <path d="M19 2v6" />
      <path d="M21 11.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7.5" />
      <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
      <circle cx="9" cy="9" r="2" />
    </Icon>
  );
}

/** The editor bar's Insert button: a button's outline. */
export function ButtonShapeIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <rect width="20" height="12" x="2" y="6" rx="2" />
      <path d="M7 12h.01" />
      <path d="M12 12h.01" />
      <path d="M17 12h.01" />
    </Icon>
  );
}

/** The editor bar's Cover image: a book with a picture. */
export function CoverImageIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="m20 13.7-2.1-2.1a2 2 0 0 0-2.8 0L9.7 17" />
      <path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20" />
      <circle cx="10" cy="8" r="2" />
    </Icon>
  );
}

/** The editor bar's Article details: sliders. */
export function SlidersIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3" />
      <path d="M14 2v4M8 10v4M16 18v4" />
    </Icon>
  );
}

/** Save draft and Save changes, as the AGT Knowledge Base's editor's Save. */
export function SaveIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z" />
      <path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7" />
      <path d="M7 3v4a1 1 0 0 0 1 1h7" />
    </Icon>
  );
}

/** Submit for review and the other submissions: a paper plane. */
export function SendIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19a.496.496 0 0 0-.635-.635l-19 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z" />
      <path d="m21.854 2.147-10.94 10.939" />
    </Icon>
  );
}

/** The header's Write button (#55): a pen over a line. */
export function PenIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </Icon>
  );
}

/** The header's Moderation button (#55): a shield with a check. */
export function ShieldCheckIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
      <path d="m9 12 2 2 4-4" />
    </Icon>
  );
}

/** The header's Statistics button (#55): three bars. */
export function ChartIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M3 3v18h18" />
      <path d="M8 17v-5" />
      <path d="M13 17V8" />
      <path d="M18 17v-9" />
    </Icon>
  );
}

/** The article list's Filters button (#55): a funnel. */
export function FilterIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3Z" />
    </Icon>
  );
}

/** A row's More actions menu (#55): three dots. */
export function MoreIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <circle cx="5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
    </Icon>
  );
}

/** The article list's search field (#55): a magnifier. */
export function SearchIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <circle cx="11" cy="11" r="7" />
      <path d="m21 21-4.3-4.3" />
    </Icon>
  );
}

/** The header's Import button (#55): an arrow up into a tray. */
export function UploadIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <path d="m17 8-5-5-5 5" />
      <path d="M12 3v12" />
    </Icon>
  );
}

/** Export (#55): an arrow down into a tray. */
export function DownloadIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <path d="m7 10 5 5 5-5" />
      <path d="M12 15V3" />
    </Icon>
  );
}

/** Delete (#55): a bin. */
export function TrashIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M3 6h18" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    </Icon>
  );
}

/** Withdraw and Restore (#55): an arrow turning back. */
export function UndoIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M3 7v6h6" />
      <path d="M21 17a9 9 0 0 0-15-6.7L3 13" />
    </Icon>
  );
}

/** A pinned article (#55): a pin. */
export function PinIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
    </Icon>
  );
}

/** The header's Categories button (#55): a tag. */
export function TagIcon({ className }: Omit<IconProps, 'children'>) {
  return (
    <Icon className={className}>
      <path d="M12.586 2.586A2 2 0 0 0 11.172 2H4a2 2 0 0 0-2 2v7.172a2 2 0 0 0 .586 1.414l8.704 8.704a2.426 2.426 0 0 0 3.42 0l6.58-6.58a2.426 2.426 0 0 0 0-3.42z" />
      <circle cx="7.5" cy="7.5" r=".5" fill="currentColor" />
    </Icon>
  );
}
