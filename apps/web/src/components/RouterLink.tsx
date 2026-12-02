import { Link as TanStackLink } from "@tanstack/react-router";
import type { AnchorHTMLAttributes, Ref } from "react";

type RouterLinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & {
  readonly href?: string;
  readonly to?: string;
  readonly ref?: Ref<HTMLAnchorElement>;
};

function isExternalHref(href: string): boolean {
  return (
    href.startsWith("/api/") ||
    href.startsWith("http://") ||
    href.startsWith("https://") ||
    href.startsWith("mailto:") ||
    href.startsWith("#")
  );
}

/**
 * Bridges Astryx's `<LinkProvider>` to TanStack Router so every Astryx `<Link>`
 * and `<Button href="...">` navigates client-side without full page reloads.
 */
export function RouterLink({ href, to, target, children, ...rest }: RouterLinkProps) {
  if (!href || isExternalHref(href) || target === "_blank") {
    return (
      <a href={href} target={target} {...rest}>
        {children}
      </a>
    );
  }

  return (
    <TanStackLink to={to ?? href} {...rest}>
      {children}
    </TanStackLink>
  );
}
