import { type FileBadgeTone, resolveFileTypeVisual } from "../lib/file-types";

const BADGE_TEXT_COLOR = "var(--vexel-file-badge-text, var(--color-background-card))";

const TONE_PALETTE: Readonly<Record<FileBadgeTone, string>> = {
  blue: "var(--vexel-file-badge-blue, var(--color-icon-blue))",
  green: "var(--vexel-file-badge-green, var(--color-icon-green))",
  orange: "var(--vexel-file-badge-orange, var(--color-icon-orange))",
  red: "var(--vexel-file-badge-red, var(--color-icon-red))",
  sky: "var(--vexel-file-badge-sky, var(--color-icon-cyan))",
  purple: "var(--vexel-file-badge-purple, var(--color-icon-purple))",
  violet: "var(--vexel-file-badge-violet, var(--color-icon-purple))",
  pink: "var(--vexel-file-badge-pink, var(--color-icon-pink))",
  amber: "var(--vexel-file-badge-amber, var(--color-icon-yellow))",
  teal: "var(--vexel-file-badge-teal, var(--color-icon-teal))",
  indigo: "var(--vexel-file-badge-indigo, var(--color-icon-blue))",
  slate: "var(--vexel-file-badge-gray, var(--color-icon-gray))",
  neutral: "var(--vexel-file-badge-gray, var(--color-icon-gray))",
};

export interface FileTypeIconProps {
  readonly fileName: string;
  readonly mimeType?: string | null | undefined;
  readonly size?: "sm" | "lg" | undefined;
}

/**
 * Consistent rounded document SVG icon with a format badge (PDF, XLSX, PNG, MP4, etc.).
 * Scales sharply from 24px list rows to 64px+ tile cards in both Light and Dark themes.
 */
export function FileTypeIcon({ fileName, mimeType, size = "sm" }: FileTypeIconProps) {
  const { label, tone } = resolveFileTypeVisual(fileName, mimeType);
  const palette = TONE_PALETTE[tone];
  const hasLabel = label.length > 0;
  const fontSize = label.length >= 4 ? 7.8 : label.length === 3 ? 9 : 9.8;

  return (
    <svg
      data-vexel-file-icon={size}
      viewBox="0 0 40 44"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      {/* Rounded document body with folded top-right corner */}
      <path
        d="M8 2H24.6C25.66 2 26.68 2.42 27.43 3.17L34.83 10.57C35.58 11.32 36 12.34 36 13.4V36C36 39.31 33.31 42 30 42H8C4.69 42 2 39.31 2 36V8C2 4.69 4.69 2 8 2Z"
        fill="none"
        stroke="var(--color-icon-secondary)"
        strokeWidth="1.25"
      />
      {/* Folded corner flap */}
      <path
        d="M25 2.4V9.5C25 11.16 26.34 12.5 28 12.5H35.6"
        stroke="var(--color-icon-secondary)"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Subtle document lines */}
      <rect
        x="8"
        y="12"
        width="12"
        height="2.2"
        rx="1.1"
        fill="var(--color-text-secondary)"
        opacity="0.32"
      />
      <rect
        x="8"
        y="17"
        width="20"
        height="2.2"
        rx="1.1"
        fill="var(--color-text-secondary)"
        opacity="0.22"
      />

      {hasLabel ? (
        <>
          <rect x="4" y="23.5" width="30" height="13.5" rx="4.25" fill={palette} />
          <text
            x="19"
            y="33.1"
            textAnchor="middle"
            fill={BADGE_TEXT_COLOR}
            fontSize={fontSize}
            fontWeight="700"
            fontFamily="system-ui, -apple-system, BlinkMacSystemFont, sans-serif"
            letterSpacing="0.02em"
          >
            {label}
          </text>
        </>
      ) : (
        <rect
          x="8"
          y="22"
          width="16"
          height="2.2"
          rx="1.1"
          fill="var(--color-text-secondary)"
          opacity="0.22"
        />
      )}
    </svg>
  );
}
