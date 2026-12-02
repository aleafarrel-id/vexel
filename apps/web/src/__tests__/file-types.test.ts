import { describe, expect, it } from "bun:test";
import { resolveFileTypeVisual } from "../lib/file-types";

describe("resolveFileTypeVisual", () => {
  it("maps common office, media, archive, and code extensions consistently", () => {
    expect(resolveFileTypeVisual("Report.PDF")).toEqual({ label: "PDF", tone: "red" });
    expect(resolveFileTypeVisual("budget.xlsx")).toEqual({ label: "XLSX", tone: "green" });
    expect(resolveFileTypeVisual("photo.jpeg")).toEqual({ label: "JPG", tone: "sky" });
    expect(resolveFileTypeVisual("backup.tar.gz")).toEqual({ label: "TGZ", tone: "amber" });
    expect(resolveFileTypeVisual("App.tsx")).toEqual({ label: "TSX", tone: "teal" });
    expect(resolveFileTypeVisual("Dockerfile")).toEqual({ label: "DKR", tone: "teal" });
  });

  it("uses MIME type to disambiguate .ts video and extensionless files", () => {
    expect(resolveFileTypeVisual("clip.ts", "video/mp2t")).toEqual({ label: "TS", tone: "violet" });
    expect(resolveFileTypeVisual("README", "text/plain")).toEqual({ label: "TXT", tone: "slate" });
    expect(resolveFileTypeVisual("unknown.xyz", "application/octet-stream")).toEqual({
      label: "",
      tone: "neutral",
    });
  });
});
