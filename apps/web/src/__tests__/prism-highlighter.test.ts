import { describe, expect, it } from "bun:test";
import { highlightCode, resolvePrismLanguage } from "../features/preview/text/prism-highlighter";

describe("prism-highlighter", () => {
  it("resolves code, config, and markup files while leaving plain text/lyrics unhighlighted", () => {
    expect(resolvePrismLanguage("app.tsx")).toBe("tsx");
    expect(resolvePrismLanguage("index.ts")).toBe("typescript");
    expect(resolvePrismLanguage("styles.css")).toBe("css");
    expect(resolvePrismLanguage("index.html")).toBe("markup");
    expect(resolvePrismLanguage("Dockerfile")).toBe("docker");
    expect(resolvePrismLanguage(".env.local")).toBe("ini");
    expect(resolvePrismLanguage("notes.txt")).toBeNull();
    expect(resolvePrismLanguage("lyrics.lrc")).toBeNull();
  });

  it("highlights TypeScript/TSX with dependency loading and escapes raw HTML/XSS", async () => {
    const tsHtml = await highlightCode("const count: number = 42;", "typescript");
    expect(tsHtml).toContain('class="token keyword"');
    expect(tsHtml).toContain('class="token number"');

    const markupHtml = await highlightCode("<script>alert(1)</script>", "markup");
    expect(markupHtml).toContain("&lt;");
    expect(markupHtml).not.toContain("<script>");
  });

  it("returns null for empty or oversized payloads without blocking", async () => {
    expect(await highlightCode("", "javascript")).toBeNull();
    expect(await highlightCode("x".repeat(250_001), "javascript")).toBeNull();
  });
});
