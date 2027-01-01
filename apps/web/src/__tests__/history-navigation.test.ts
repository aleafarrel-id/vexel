import { describe, expect, it } from "bun:test";
import {
  canNavigateBackOutOfApp,
  canPopPreviewEntry,
  isTransferBeforeUnloadSuppressed,
  resolveDriveTabNavigation,
  shouldPromptExitOnBack,
  suppressTransferBeforeUnload,
} from "../lib/history-navigation";

describe("Mobile Back & History Navigation Rules", () => {
  describe("canPopPreviewEntry", () => {
    it("returns true only when preview was pushed in-app and history can go back", () => {
      expect(canPopPreviewEntry({ vexelPreviewPushed: true }, true)).toBe(true);
      expect(canPopPreviewEntry({ vexelPreviewPushed: true }, false)).toBe(false);
      expect(canPopPreviewEntry({ vexelPreviewPushed: false }, true)).toBe(false);
      expect(canPopPreviewEntry({}, true)).toBe(false);
      expect(canPopPreviewEntry(undefined, true)).toBe(false);
    });
  });

  describe("resolveDriveTabNavigation (Home-Rooted Single-Top Secondary Tabs)", () => {
    it("pushes with my-files-root origin when leaving My Files root for a secondary tab", () => {
      expect(
        resolveDriveTabNavigation({
          currentTab: "my-files",
          nextTab: "starred",
          currentFolderId: null,
          isSearchActive: false,
          tabOrigin: undefined,
          canGoBack: false,
        }),
      ).toEqual({
        kind: "push",
        search: { tab: "starred" },
        state: { vexelTabOrigin: "my-files-root" },
      });
    });

    it("pushes with my-files-folder origin when leaving a nested folder for a secondary tab", () => {
      expect(
        resolveDriveTabNavigation({
          currentTab: "my-files",
          nextTab: "trash",
          currentFolderId: "01900000-0000-7000-8000-000000000001",
          isSearchActive: false,
          tabOrigin: undefined,
          canGoBack: true,
        }),
      ).toEqual({
        kind: "push",
        search: { tab: "trash" },
        state: { vexelTabOrigin: "my-files-folder" },
      });
    });

    it("replaces in place when hopping between secondary tabs while preserving origin", () => {
      expect(
        resolveDriveTabNavigation({
          currentTab: "starred",
          nextTab: "shared",
          currentFolderId: null,
          isSearchActive: false,
          tabOrigin: "my-files-root",
          canGoBack: true,
        }),
      ).toEqual({
        kind: "replace",
        search: { tab: "shared" },
        state: { vexelTabOrigin: "my-files-root" },
      });
    });

    it("pops back to My Files root when returning from a secondary tab opened from root", () => {
      expect(
        resolveDriveTabNavigation({
          currentTab: "shared",
          nextTab: "my-files",
          currentFolderId: null,
          isSearchActive: false,
          tabOrigin: "my-files-root",
          canGoBack: true,
        }),
      ).toEqual({ kind: "pop" });
    });

    it("replaces to /drive when returning to My Files from a cold-loaded or folder-origin tab", () => {
      expect(
        resolveDriveTabNavigation({
          currentTab: "trash",
          nextTab: "my-files",
          currentFolderId: null,
          isSearchActive: false,
          tabOrigin: "my-files-folder",
          canGoBack: true,
        }),
      ).toEqual({ kind: "replace", search: {} });

      expect(
        resolveDriveTabNavigation({
          currentTab: "starred",
          nextTab: "my-files",
          currentFolderId: null,
          isSearchActive: false,
          tabOrigin: undefined,
          canGoBack: false,
        }),
      ).toEqual({ kind: "replace", search: {} });
    });

    it("is a no-op when tapping the active tab at root, or pushes root when nested in My Files", () => {
      expect(
        resolveDriveTabNavigation({
          currentTab: "starred",
          nextTab: "starred",
          currentFolderId: null,
          isSearchActive: false,
          tabOrigin: "my-files-root",
          canGoBack: true,
        }),
      ).toEqual({ kind: "noop" });

      expect(
        resolveDriveTabNavigation({
          currentTab: "my-files",
          nextTab: "my-files",
          currentFolderId: null,
          isSearchActive: false,
          tabOrigin: undefined,
          canGoBack: false,
        }),
      ).toEqual({ kind: "noop" });

      expect(
        resolveDriveTabNavigation({
          currentTab: "my-files",
          nextTab: "my-files",
          currentFolderId: "01900000-0000-7000-8000-000000000001",
          isSearchActive: false,
          tabOrigin: undefined,
          canGoBack: true,
        }),
      ).toEqual({ kind: "push", search: {} });
    });
  });

  describe("shouldPromptExitOnBack (Mobile Exit Confirmation Guard)", () => {
    it("opens confirmation only when popping back from armed root onto sentinel while enabled", () => {
      expect(
        shouldPromptExitOnBack({
          enabled: true,
          isAtRoot: true,
          wasArmed: true,
          isArming: false,
          isSentinelState: true,
          isBypassed: false,
        }),
      ).toBe(true);

      // Never prompts on desktop (enabled: false)
      expect(
        shouldPromptExitOnBack({
          enabled: false,
          isAtRoot: true,
          wasArmed: true,
          isArming: false,
          isSentinelState: true,
          isBypassed: false,
        }),
      ).toBe(false);

      // Never prompts while arming the sentinel, while nested, or after confirming leave
      expect(
        shouldPromptExitOnBack({
          enabled: true,
          isAtRoot: true,
          wasArmed: true,
          isArming: true,
          isSentinelState: true,
          isBypassed: false,
        }),
      ).toBe(false);
      expect(
        shouldPromptExitOnBack({
          enabled: true,
          isAtRoot: false,
          wasArmed: true,
          isArming: false,
          isSentinelState: true,
          isBypassed: false,
        }),
      ).toBe(false);
      expect(
        shouldPromptExitOnBack({
          enabled: true,
          isAtRoot: true,
          wasArmed: true,
          isArming: false,
          isSentinelState: true,
          isBypassed: true,
        }),
      ).toBe(false);
    });

    it("detects when history.back() can exit vs fresh tab / standalone PWA", () => {
      expect(canNavigateBackOutOfApp(2, false)).toBe(true);
      expect(canNavigateBackOutOfApp(1, false)).toBe(false);
      expect(canNavigateBackOutOfApp(3, true)).toBe(false);
    });

    it("temporarily suppresses beforeunload after explicit Leave confirmation", () => {
      suppressTransferBeforeUnload(1_000);
      expect(isTransferBeforeUnloadSuppressed(Date.now())).toBe(true);
      expect(isTransferBeforeUnloadSuppressed(Date.now() + 2_000)).toBe(false);
    });
  });
});
