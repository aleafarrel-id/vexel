import { describe, expect, it } from "bun:test";
import { resolveFileTypeVisual } from "../lib/file-types";

describe("resolveFileTypeVisual", () => {
  it("maps common office, media, archive, and code extensions consistently", () => {
    expect(resolveFileTypeVisual("Report.PDF")).toEqual({ label: "PDF", tone: "red" });
    expect(resolveFileTypeVisual("budget.xlsx")).toEqual({ label: "XLSX", tone: "green" });
    expect(resolveFileTypeVisual("photo.jpeg")).toEqual({ label: "JPG", tone: "sky" });
    expect(resolveFileTypeVisual("backup.tar.gz")).toEqual({ label: "TGZ", tone: "amber" });
    expect(resolveFileTypeVisual("ubuntu.iso")).toEqual({ label: "ISO", tone: "amber" });
    expect(resolveFileTypeVisual("archive.rar")).toEqual({ label: "RAR", tone: "amber" });
    expect(resolveFileTypeVisual("bundle.zip")).toEqual({ label: "ZIP", tone: "amber" });
    expect(resolveFileTypeVisual("distro.torrent")).toEqual({ label: "TRNT", tone: "amber" });
    expect(resolveFileTypeVisual("movie.srt")).toEqual({ label: "SRT", tone: "slate" });
    expect(resolveFileTypeVisual("song.lrc")).toEqual({ label: "LRC", tone: "slate" });
    expect(resolveFileTypeVisual("anime.ass")).toEqual({ label: "ASS", tone: "slate" });
    expect(resolveFileTypeVisual("cert.pem")).toEqual({ label: "PEM", tone: "red" });
    expect(resolveFileTypeVisual("local.sqlite")).toEqual({ label: "SQLT", tone: "indigo" });
    expect(resolveFileTypeVisual("App.tsx")).toEqual({ label: "TSX", tone: "teal" });
    expect(resolveFileTypeVisual("Dockerfile")).toEqual({ label: "DKR", tone: "teal" });
  });

  it("uses MIME type to disambiguate .ts video and extensionless files", () => {
    expect(resolveFileTypeVisual("clip.ts", "video/mp2t")).toEqual({ label: "TS", tone: "violet" });
    expect(resolveFileTypeVisual("README", "text/plain")).toEqual({ label: "TXT", tone: "slate" });
    expect(resolveFileTypeVisual("download", "application/x-bittorrent")).toEqual({
      label: "TRNT",
      tone: "amber",
    });
    expect(resolveFileTypeVisual("disc", "application/x-iso9660-image")).toEqual({
      label: "ISO",
      tone: "amber",
    });
    expect(resolveFileTypeVisual("unknown.xyz", "application/octet-stream")).toEqual({
      label: "",
      tone: "neutral",
    });
  });
});
