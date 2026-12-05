import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Icon } from "@astryxdesign/core/Icon";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import { Suspense, isValidElement, lazy } from "react";
import Markdown, { type Components } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { CloseIcon } from "../../../lib/icons";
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
  readonly onClose: () => void;
}

/**
 * Lazy-loaded GFM Markdown renderer. Never enables `rehype-raw`, so any raw HTML
 * inside Markdown is rendered strictly as escaped literal text.
 */
export default function MarkdownRenderedPane({ content, onClose }: MarkdownRenderedPaneProps) {
  const isCompact = useMediaQuery("(max-width: 639px)");

  return (
    <Card data-vexel-md-preview-card="" variant="default" padding={0} width="100%">
      <HStack
        data-vexel-md-pane-header=""
        hAlign="between"
        vAlign="center"
        paddingInline={isCompact ? 3 : 4}
        paddingBlock={2}
        gap={2}
      >
        <Text type="supporting" size="xsm">
          Rendered preview
        </Text>
        <Button
          variant="ghost"
          size="sm"
          isIconOnly
          label="Close rendered preview"
          tooltip="Close preview"
          icon={<Icon icon={CloseIcon} size="sm" />}
          onClick={onClose}
        />
      </HStack>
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
    </Card>
  );
}
