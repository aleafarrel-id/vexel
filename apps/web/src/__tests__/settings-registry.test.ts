import { describe, expect, test } from "bun:test";
import type { AdminInviteDto } from "@vexel/shared/core";
import {
  QUOTA_PRESET_OPTIONS,
  SETTINGS_PANELS,
  buildByteSelectorOptions,
  getInviteStatus,
  getMobileSettingsPanels,
  getVisibleSettingsGroups,
  getVisibleSettingsPanels,
  resolveSafeMobilePanel,
  searchMobileSettingsPanels,
  searchSettingsPanels,
} from "../features/settings/settings-registry";

const NOW_MS = 1_770_000_000_000;

function makeInvite(overrides: Partial<AdminInviteDto> = {}): AdminInviteDto {
  return {
    id: "01950000-0000-7000-8000-000000000010",
    type: "REGISTRATION_INVITE",
    targetUserId: null,
    createdBy: "01950000-0000-7000-8000-000000000001",
    maxUses: 5,
    usedCount: 1,
    expiresAt: NOW_MS + 86_400_000,
    createdAt: NOW_MS - 3_600_000,
    ...overrides,
  };
}

describe("settings-registry helpers", () => {
  test("role-gates Administration panels and groups strictly to admins", () => {
    const memberPanels = getVisibleSettingsPanels(false).map((p) => p.id);
    expect(memberPanels).toEqual(["profile", "security", "appearance", "shortcuts"]);
    expect(getVisibleSettingsGroups(false).map((g) => g.id)).toEqual(["account", "preferences"]);

    const adminPanels = getVisibleSettingsPanels(true).map((p) => p.id);
    expect(adminPanels).toEqual([
      "profile",
      "security",
      "appearance",
      "shortcuts",
      "admin-overview",
      "admin-workspace",
      "admin-users",
      "admin-invites",
      "admin-backups",
    ]);
    expect(getVisibleSettingsGroups(true).map((g) => g.id)).toEqual([
      "account",
      "preferences",
      "administration",
    ]);
  });

  test("searchSettingsPanels respects role boundaries and matches keywords", () => {
    expect(searchSettingsPanels("theme", false).map((p) => p.id)).toEqual(["appearance"]);
    expect(searchSettingsPanels("f2", false).map((p) => p.id)).toEqual(["shortcuts"]);
    expect(searchSettingsPanels("invite", false)).toEqual([]);
    expect(searchSettingsPanels("invite", true).map((p) => p.id)).toEqual(["admin-invites"]);
    expect(searchSettingsPanels("disk", true).map((p) => p.id)).toEqual(["admin-overview"]);
    expect(searchSettingsPanels("backup", false)).toEqual([]);
    expect(searchSettingsPanels("backup", true).map((p) => p.id)).toEqual(["admin-backups"]);
    expect(searchSettingsPanels("restore", true).map((p) => p.id)).toEqual(["admin-backups"]);
  });

  test("mobile settings helpers omit desktop-only panels, enforce RBAC, and clear stale admin panel IDs", () => {
    for (const panel of SETTINGS_PANELS) {
      expect(panel.mobileSubtitle.trim().length).toBeGreaterThan(0);
    }

    const mobileMemberPanels = getMobileSettingsPanels(false);
    expect(mobileMemberPanels.map((p) => p.id)).toEqual(["profile", "security", "appearance"]);

    const mobileAdminPanels = getMobileSettingsPanels(true);
    expect(mobileAdminPanels.map((p) => p.id)).toEqual([
      "profile",
      "security",
      "appearance",
      "admin-overview",
      "admin-workspace",
      "admin-users",
      "admin-invites",
      "admin-backups",
    ]);

    expect(searchMobileSettingsPanels("f2", true)).toEqual([]);
    expect(searchMobileSettingsPanels("invite", false)).toEqual([]);
    expect(searchMobileSettingsPanels("invite", true).map((p) => p.id)).toEqual(["admin-invites"]);

    // Mid-session admin demotion safely falls back to root instead of keeping a stale admin panel ID.
    expect(resolveSafeMobilePanel("admin-users", mobileAdminPanels)?.id).toBe("admin-users");
    expect(resolveSafeMobilePanel("admin-users", mobileMemberPanels)).toBeNull();
    expect(resolveSafeMobilePanel("shortcuts", mobileAdminPanels)).toBeNull();
    expect(resolveSafeMobilePanel(null, mobileMemberPanels)).toBeNull();
  });

  test("buildByteSelectorOptions preserves custom non-preset byte sizes without duplicating presets", () => {
    const presetVal = 10 * 1024 * 1024 * 1024;
    const sameCount = buildByteSelectorOptions(QUOTA_PRESET_OPTIONS, presetVal, () => "Custom");
    expect(sameCount).toHaveLength(QUOTA_PRESET_OPTIONS.length);

    const customBytes = 15 * 1024 * 1024 * 1024;
    const withCustom = buildByteSelectorOptions(
      QUOTA_PRESET_OPTIONS,
      customBytes,
      () => "15 GiB (custom)",
    );
    expect(withCustom).toHaveLength(QUOTA_PRESET_OPTIONS.length + 1);
    expect(withCustom[0]).toEqual({ value: String(customBytes), label: "15 GiB (custom)" });
  });

  test("getInviteStatus distinguishes active, expired, and exhausted invites", () => {
    expect(getInviteStatus(makeInvite(), NOW_MS)).toEqual({ label: "Active", tone: "active" });
    expect(getInviteStatus(makeInvite({ expiresAt: NOW_MS - 1 }), NOW_MS)).toEqual({
      label: "Expired",
      tone: "inactive",
    });
    expect(getInviteStatus(makeInvite({ usedCount: 5, maxUses: 5 }), NOW_MS)).toEqual({
      label: "Used up",
      tone: "inactive",
    });
  });
});
