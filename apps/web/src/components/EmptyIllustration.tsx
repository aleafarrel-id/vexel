interface EmptyIllustrationProps {
  readonly src: string;
  readonly size?: number;
}

/**
 * Decorative SVG illustration for empty states and fallback views.
 */
export function EmptyIllustration({ src, size = 180 }: EmptyIllustrationProps) {
  return (
    <img
      src={src}
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      data-vexel-empty-illustration=""
    />
  );
}
