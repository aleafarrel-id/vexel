import { VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import { Suspense, isValidElement, lazy } from "react";
import Markdown, { type Components } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { MARKDOWN_SANITIZE_SCHEMA, safeMarkdownUrlTransform } from "./markdown-safety";

const MermaidDiagramBlock = lazy(() => import("./MermaidDiagramBlock"));

const REMARK_PLUGINS = [remarkGfm];
const REHYPE_PLUGINS = [rehypeRaw, [rehypeSanitize, MARKDOWN_SANITIZE_SCHEMA]] as Parameters<
  typeof Markdown
>[0]["rehypePlugins"];

const MARKDOWN_COMPONENTS: Components = {
  a: ({ href, children }) => {
    const safeHref = href ? safeMarkdownUrlTransform(href) : "";
    if (!safeHref) {
      return <Text as="span">{children}</Text>;
    }
    const isExternal = safeHref.startsWith("http://") || safeHref.startsWith("https://");
    return (
      <a
        href={safeHref}
        target={isExternal ? "_blank" : undefined}
        rel={isExternal ? "noopener noreferrer nofollow" : undefined}
      >
        {children}
      </a>
    );
  },
  img: ({ src, alt }) => {
    const safeSrc = src ? safeMarkdownUrlTransform(src) : "";
    if (!safeSrc) {
      return null;
    }
    return <img src={safeSrc} alt={alt ?? ""} loading="lazy" decoding="async" />;
  },
  input: ({ type, checked }) => {
    if (type !== "checkbox") {
      return null;
    }
    return <input type="checkbox" checked={Boolean(checked)} disabled readOnly />;
  },
  pre: ({ children }) => {
    if (isValidElement<{ className?: string; children?: unknown }>(children)) {
      const className = children.props.className ?? "";
      if (className.includes("language-mermaid")) {
        const rawCode = String(children.props.children ?? "").replace(/\n$/, "");
        return (
          <Suspense
            fallback={
              <pre>
                <code>{rawCode}</code>
              </pre>
            }
          >
            <MermaidDiagramBlock code={rawCode} />
          </Suspense>
        );
      }
    }
    return <pre>{children}</pre>;
  },
};

export interface MarkdownRenderedPaneProps {
  readonly content: string;
}

/**
 * Lazy-loaded GFM Markdown renderer. Pairs `rehype-raw` with strict `rehype-sanitize`
 * (`MARKDOWN_SANITIZE_SCHEMA`) and `safeMarkdownUrlTransform` so raw HTML is sanitized
 * before rendering (scripts, iframes, style tags, and `on*` handlers are stripped).
 */
export default function MarkdownRenderedPane({ content }: MarkdownRenderedPaneProps) {
  const isCompact = useMediaQuery("(max-width: 639px)");

  return (
    <VStack data-vexel-md-body="" gap={0} padding={isCompact ? 3 : 5}>
      <Markdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
        urlTransform={safeMarkdownUrlTransform}
        components={MARKDOWN_COMPONENTS}
      >
        {content}
      </Markdown>
    </VStack>
  );
}
