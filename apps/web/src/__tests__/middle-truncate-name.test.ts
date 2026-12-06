import { describe, expect, it } from "bun:test";
import { splitMiddleName } from "../components/MiddleTruncateName";

describe("splitMiddleName", () => {
  it("keeps short names intact without splitting", () => {
    expect(splitMiddleName("report.pdf")).toEqual({ head: "report.pdf", tail: "" });
    expect(splitMiddleName("My Folder", true)).toEqual({ head: "My Folder", tail: "" });
  });

  it("preserves distinguishing stem suffix and extension for long files", () => {
    expect(splitMiddleName("Laporan_Keuangan_Tahunan_2026_Final_v2.pdf")).toEqual({
      head: "Laporan_Keuangan_Tahunan_2026_Fi",
      tail: "nal_v2.pdf",
    });
  });

  it("keeps extension intact when stem is short but extension is long", () => {
    expect(splitMiddleName("data.longextensionname")).toEqual({
      head: "data",
      tail: ".longextensionname",
    });
  });

  it("preserves trailing characters for long folder names and extensionless files", () => {
    expect(splitMiddleName("Terbaik Terbaik - Remastered 2022", true)).toEqual({
      head: "Terbaik Terbaik - Remastere",
      tail: "d 2022",
    });
    expect(splitMiddleName("README_DEPLOYMENT_INSTRUCTIONS_2026")).toEqual({
      head: "README_DEPLOYMENT_INSTRUCTION",
      tail: "S_2026",
    });
  });
});
