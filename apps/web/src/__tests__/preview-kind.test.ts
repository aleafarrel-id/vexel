import { describe, expect, it } from "bun:test";
import { resolvePreviewKind } from "../features/preview/preview-kind";

describe("resolvePreviewKind", () => {
  it("classifies raster images, PDF, video, audio, and safe text/code files", () => {
    expect(resolvePreviewKind("photo.png", "image/png")).toBe("image");
    expect(resolvePreviewKind("invoice.pdf", "application/pdf")).toBe("pdf");
    expect(resolvePreviewKind("clip.mp4", "video/mp4")).toBe("video");
    expect(resolvePreviewKind("track.mp3", "audio/mpeg")).toBe("audio");
    expect(resolvePreviewKind("notes.md", "text/markdown")).toBe("text");
    expect(resolvePreviewKind("config.json", "application/json")).toBe("text");
    expect(resolvePreviewKind("Dockerfile")).toBe("text");
    expect(resolvePreviewKind("lyrics.lrc", "application/octet-stream")).toBe("text");
    expect(resolvePreviewKind("styles.css", "text/css")).toBe("text");
    expect(resolvePreviewKind("app.js", "application/javascript")).toBe("text");
    expect(resolvePreviewKind("Widget.jsx")).toBe("text");
    expect(resolvePreviewKind("index.ts")).toBe("text");
    expect(resolvePreviewKind(".env.local")).toBe("text");
    expect(resolvePreviewKind(".gitignore")).toBe("text");
    expect(resolvePreviewKind("script.unknown", "text/x-python")).toBe("text");
  });

  it("classifies Word, Excel, and PowerPoint Office documents by extension or MIME type", () => {
    expect(
      resolvePreviewKind(
        "report.docx",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ),
    ).toBe("docx");
    expect(resolvePreviewKind("proposal.DOCX", "application/octet-stream")).toBe("docx");
    expect(
      resolvePreviewKind(
        "budget.xlsx",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      ),
    ).toBe("xlsx");
    expect(
      resolvePreviewKind(
        "roadmap.pptx",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      ),
    ).toBe("pptx");
  });

  it("classifies ZIP and RAR archives as archive preview while keeping Office OpenXML documents distinct", () => {
    expect(resolvePreviewKind("archive.zip", "application/zip")).toBe("archive");
    expect(resolvePreviewKind("backup.ZIP", "application/octet-stream")).toBe("archive");
    expect(resolvePreviewKind("release.rar", "application/vnd.rar")).toBe("archive");
  });

  it("never classifies SVG or HTML as live image/document and falls back on binaries", () => {
    expect(resolvePreviewKind("vector.svg", "image/svg+xml")).toBe("text");
    expect(resolvePreviewKind("page.html", "text/html")).toBe("text");
    expect(resolvePreviewKind("legacy.doc", "application/msword")).toBe("unsupported");
    expect(resolvePreviewKind("installer.exe", "application/octet-stream")).toBe("unsupported");
  });
});
