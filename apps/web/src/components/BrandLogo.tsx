interface BrandLogoProps {
  readonly size?: number;
}

/**
 * Canonical frameless Vexel brand mark used consistently across Auth, Setup, and Workspace navigation.
 */
export function BrandLogo({ size = 32 }: BrandLogoProps) {
  return (
    <img
      src="/vexel-logo.svg"
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      data-vexel-logo=""
    />
  );
}
