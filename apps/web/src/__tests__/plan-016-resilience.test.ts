import { describe, expect, it } from "bun:test";
import { extractDroppedItems } from "../features/drive/uploads/dropped-items";
import { highlightCode } from "../features/preview/text/prism-highlighter";
import { resolveThumbnailPollInterval } from "../lib/queries/nodes.queries";

describe("Plan 016: Bounded polling, dropped-items resilience & Prism json5", () => {
  it("backs off thumbnail polling from 2.5s -> 5s -> 10s and stops at 2 minutes", () => {
    const key = '["nodes","list","plan-016-test"]';
    const t0 = 1_700_000_000_000;

    expect(resolveThumbnailPollInterval(key, true, t0)).toBe(2_500);
    expect(resolveThumbnailPollInterval(key, true, t0 + 10_000)).toBe(2_500);
    expect(resolveThumbnailPollInterval(key, true, t0 + 15_000)).toBe(5_000);
    expect(resolveThumbnailPollInterval(key, true, t0 + 45_000)).toBe(10_000);
    expect(resolveThumbnailPollInterval(key, true, t0 + 120_000)).toBe(false);

    // Resetting when pending clears starts a fresh backoff window next time
    expect(resolveThumbnailPollInterval(key, false, t0 + 125_000)).toBe(false);
    expect(resolveThumbnailPollInterval(key, true, t0 + 130_000)).toBe(2_500);
  });

  it("skips a single unreadable file entry without aborting the rest of a dropped folder", async () => {
    const goodFile = new File(["hello"], "good.txt", { type: "text/plain" });
    let readCount = 0;
    const fakeFolderEntry = {
      isFile: false,
      isDirectory: true,
      name: "MyFolder",
      createReader: () => ({
        readEntries: (success: (entries: unknown[]) => void) => {
          if (readCount > 0) {
            success([]);
            return;
          }
          readCount += 1;
          success([
            {
              isFile: true,
              isDirectory: false,
              name: "broken.bin",
              file: (_ok: unknown, err: (e: Error) => void) => err(new Error("EACCES")),
            },
            {
              isFile: true,
              isDirectory: false,
              name: "good.txt",
              file: (ok: (f: File) => void) => ok(goodFile),
            },
          ]);
        },
      }),
    };

    const fakeDataTransfer = {
      items: [{ webkitGetAsEntry: () => fakeFolderEntry }],
      files: [],
    } as unknown as DataTransfer;

    const extracted = await extractDroppedItems(fakeDataTransfer);
    expect(extracted).toHaveLength(1);
    expect(extracted[0]?.relativePath).toBe("MyFolder/good.txt");
    expect(extracted[0]?.file).toBe(goodFile);
  });

  it("highlights json5 cleanly by loading its json dependency first", async () => {
    const html = await highlightCode('{ /* comment */ key: "value", }', "json5");
    expect(html).toContain("token");
  });
});
