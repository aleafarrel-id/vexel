import { VStack } from "@astryxdesign/core/Stack";
import { useEffect, useId, useRef, useState } from "react";

function resolveIsDarkTheme(el: HTMLElement | null): boolean {
  if (typeof window === "undefined") return true;
  if (el) {
    const scheme = window.getComputedStyle(el).colorScheme;
    if (scheme.includes("light") && !scheme.includes("dark")) return false;
    if (scheme.includes("dark") && !scheme.includes("light")) return true;
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/**
 * Lazy-loaded Mermaid diagram renderer using `securityLevel: "strict"` (XSS-safe).
 * Falls back cleanly to a plain `<pre><code>` block if diagram syntax is invalid.
 */
export default function MermaidDiagramBlock({ code }: { readonly code: string }) {
  const reactId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setHasError(false);

    const renderId = `vexel-mmd-${reactId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
    const isDark = resolveIsDarkTheme(containerRef.current);

    void import("mermaid")
      .then(async (mod) => {
        const mermaid = mod.default;
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: isDark ? "dark" : "default",
        });
        const { svg } = await mermaid.render(renderId, code);
        if (!cancelled && containerRef.current) {
          containerRef.current.innerHTML = svg;
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHasError(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [code, reactId]);

  if (hasError) {
    return (
      <pre>
        <code>{code}</code>
      </pre>
    );
  }

  return <VStack ref={containerRef} data-vexel-md-mermaid="" gap={0} />;
}
