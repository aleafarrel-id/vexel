import { describe, expect, it } from "bun:test";
import {
  MARKDOWN_SANITIZE_SCHEMA,
  isExternalMarkdownUrl,
  isMarkdownFile,
  safeMarkdownUrlTransform,
} from "../features/preview/text/markdown-safety";

describe("markdown-safety", () => {
  it("detects Markdown files by extension or MIME type", () => {
    expect(isMarkdownFile("README.md")).toBe(true);
    expect(isMarkdownFile("guide.MDX")).toBe(true);
    expect(isMarkdownFile("notes", "text/markdown")).toBe(true);
    expect(isMarkdownFile("script.ts", "text/typescript")).toBe(false);
    expect(isMarkdownFile("notes.txt", "text/plain")).toBe(false);
  });

  it("allows safe protocols and relative URLs while blocking XSS schemes", () => {
    expect(safeMarkdownUrlTransform("https://example.com/docs")).toBe("https://example.com/docs");
    expect(safeMarkdownUrlTransform("http://localhost:3000")).toBe("http://localhost:3000");
    expect(safeMarkdownUrlTransform("mailto:user@example.com")).toBe("mailto:user@example.com");
    expect(safeMarkdownUrlTransform("#section-1")).toBe("#section-1");
    expect(safeMarkdownUrlTransform("./assets/diagram.png")).toBe("./assets/diagram.png");

    expect(safeMarkdownUrlTransform("javascript:alert(1)")).toBe("");
    expect(safeMarkdownUrlTransform("  JaVaScRiPt:alert(1) ")).toBe("");
    expect(safeMarkdownUrlTransform("vbscript:msgbox(1)")).toBe("");
    expect(safeMarkdownUrlTransform("data:text/html,<script>alert(1)</script>")).toBe("");
    expect(safeMarkdownUrlTransform("//evil.example.com/payload")).toBe("");
    expect(safeMarkdownUrlTransform("/\\evil.example.com/payload")).toBe("");
    expect(safeMarkdownUrlTransform("\\\\evil.example.com\\payload")).toBe("");
  });

  it("identifies external HTTP(S) URLs case-insensitively (Plan 007)", () => {
    expect(safeMarkdownUrlTransform("HTTPS://example.com/docs")).toBe("HTTPS://example.com/docs");
    expect(isExternalMarkdownUrl("HTTPS://example.com/docs")).toBe(true);
    expect(isExternalMarkdownUrl("Http://example.com")).toBe(true);
    expect(isExternalMarkdownUrl("/internal/path")).toBe(false);
    expect(isExternalMarkdownUrl("#section-1")).toBe(false);
  });

  it("allows align on GitHub layout tags while excluding dangerous tags and event handlers", () => {
    expect(MARKDOWN_SANITIZE_SCHEMA.tagNames).not.toContain("script");
    expect(MARKDOWN_SANITIZE_SCHEMA.tagNames).not.toContain("iframe");
    expect(MARKDOWN_SANITIZE_SCHEMA.attributes?.div).toContain("align");
    expect(MARKDOWN_SANITIZE_SCHEMA.attributes?.["*"]).not.toContain("onerror");
    expect(MARKDOWN_SANITIZE_SCHEMA.attributes?.["*"]).not.toContain("style");
  });
});
