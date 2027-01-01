import type { IconType } from "@astryxdesign/core/Icon";
import type { AdminInviteDto } from "@vexel/shared/core";
import {
  ChartIcon,
  KeyboardIcon,
  LockIcon,
  PaletteIcon,
  PeopleIcon,
  SettingsIcon,
  StorageIcon,
  UserIcon,
  UserPlusIcon,
} from "../../lib/icons";

export type SettingsPanelId =
  | "profile"
  | "security"
  | "appearance"
  | "shortcuts"
  | "admin-overview"
  | "admin-workspace"
  | "admin-users"
  | "admin-invites"
  | "admin-backups";

export type SettingsGroupId = "account" | "preferences" | "administration";

export interface SettingsPanelMeta {
  readonly id: SettingsPanelId;
  readonly group: SettingsGroupId;
  readonly label: string;
  readonly title: string;
  readonly description: string;
  readonly mobileSubtitle: string;
  readonly icon: IconType;
  readonly adminOnly?: boolean;
  readonly desktopOnly?: boolean;
  readonly keywords: readonly string[];
}

export interface SettingsGroupMeta {
  readonly id: SettingsGroupId;
  readonly title: string;
  readonly adminOnly?: boolean;
}

export const SETTINGS_GROUPS: readonly SettingsGroupMeta[] = [
  { id: "account", title: "Account" },
  { id: "preferences", title: "Preferences" },
  { id: "administration", title: "Administration", adminOnly: true },
];

export const SETTINGS_PANELS: readonly SettingsPanelMeta[] = [
  {
    id: "profile",
    group: "account",
    label: "Profile",
    title: "Profile",
    description: "Manage your display name, account details, and personal storage quota.",
    mobileSubtitle: "Name, email & personal storage",
    icon: UserIcon,
    keywords: ["name", "display name", "email", "account", "storage", "quota", "member"],
  },
  {
    id: "security",
    group: "account",
    label: "Login & security",
    title: "Login & security",
    description: "Update your password, manage your active session, or delete your account.",
    mobileSubtitle: "Password, active session & account",
    icon: LockIcon,
    keywords: [
      "password",
      "credentials",
      "security",
      "sign out",
      "session",
      "login",
      "delete",
      "danger",
      "remove",
      "close account",
    ],
  },
  {
    id: "appearance",
    group: "preferences",
    label: "Appearance",
    title: "Appearance",
    description: "Choose your color theme and default Drive browsing layout.",
    mobileSubtitle: "Theme & default Drive layout",
    icon: PaletteIcon,
    keywords: ["theme", "dark", "light", "system", "appearance", "view", "list", "tiles"],
  },
  {
    id: "shortcuts",
    group: "preferences",
    label: "Keyboard shortcuts",
    title: "Keyboard shortcuts",
    description:
      "Built-in browser-safe shortcuts for navigating and managing files in Drive. Shortcuts are read-only.",
    mobileSubtitle: "Drive keyboard shortcuts",
    icon: KeyboardIcon,
    desktopOnly: true,
    keywords: [
      "keyboard",
      "shortcuts",
      "hotkeys",
      "keys",
      "navigation",
      "rename",
      "f2",
      "copy",
      "move",
      "search",
      "star",
      "delete",
    ],
  },
  {
    id: "admin-overview",
    group: "administration",
    label: "Overview",
    title: "Workspace overview",
    description: "Monitor storage usage, user activity, and system status across this workspace.",
    mobileSubtitle: "Storage, activity & system health",
    icon: ChartIcon,
    adminOnly: true,
    keywords: [
      "dashboard",
      "monitoring",
      "storage",
      "disk",
      "metrics",
      "files",
      "folders",
      "health",
      "overview",
      "activity",
      "chart",
      "plan",
      "r2",
      "s3",
    ],
  },
  {
    id: "admin-workspace",
    group: "administration",
    label: "Workspace",
    title: "Workspace settings",
    description: "Configure workspace branding, sign-up rules, default quotas, and upload limits.",
    mobileSubtitle: "Instance name, quotas & uploads",
    icon: SettingsIcon,
    adminOnly: true,
    keywords: [
      "workspace",
      "instance",
      "registration",
      "signup",
      "default quota",
      "upload limit",
      "max file size",
      "archive",
      "zip",
      "extract",
      "storage plan",
      "capacity",
      "r2",
      "s3",
    ],
  },
  {
    id: "admin-users",
    group: "administration",
    label: "Users",
    title: "Users & access",
    description: "Manage member roles, storage quotas, account status, and password reset links.",
    mobileSubtitle: "Members, roles & storage limits",
    icon: PeopleIcon,
    adminOnly: true,
    keywords: ["users", "members", "roles", "admin", "suspend", "quota", "reset password"],
  },
  {
    id: "admin-invites",
    group: "administration",
    label: "Invites",
    title: "Registration invites",
    description: "Create and revoke invite links so new members can register an account.",
    mobileSubtitle: "Registration & password reset links",
    icon: UserPlusIcon,
    adminOnly: true,
    keywords: ["invite", "invites", "code", "register", "new user", "link", "revoke"],
  },
  {
    id: "admin-backups",
    group: "administration",
    label: "Backups",
    title: "Backups & restore",
    description: "Create, download, and restore workspace database snapshots.",
    mobileSubtitle: "Database snapshots & restore",
    icon: StorageIcon,
    adminOnly: true,
    keywords: [
      "backup",
      "backups",
      "restore",
      "snapshot",
      "snapshots",
      "database",
      "sqlite",
      "postgres",
      "pg_dump",
      "pg_restore",
      "recovery",
      "download",
      "import",
      "export",
      "s3",
      "r2",
    ],
  },
];

export function getVisibleSettingsPanels(isAdmin: boolean): readonly SettingsPanelMeta[] {
  return SETTINGS_PANELS.filter((panel) => !panel.adminOnly || isAdmin);
}

export function getMobileSettingsPanels(isAdmin: boolean): readonly SettingsPanelMeta[] {
  return SETTINGS_PANELS.filter((panel) => (!panel.adminOnly || isAdmin) && !panel.desktopOnly);
}

export function getVisibleSettingsGroups(isAdmin: boolean): readonly SettingsGroupMeta[] {
  return SETTINGS_GROUPS.filter((group) => !group.adminOnly || isAdmin);
}

function filterPanelsByQuery(
  panels: readonly SettingsPanelMeta[],
  query: string,
): readonly SettingsPanelMeta[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return panels;

  return panels.filter((panel) => {
    if (panel.label.toLowerCase().includes(normalized)) return true;
    if (panel.title.toLowerCase().includes(normalized)) return true;
    if (panel.description.toLowerCase().includes(normalized)) return true;
    return panel.keywords.some((kw) => kw.includes(normalized));
  });
}

export function searchSettingsPanels(
  query: string,
  isAdmin: boolean,
): readonly SettingsPanelMeta[] {
  return filterPanelsByQuery(getVisibleSettingsPanels(isAdmin), query);
}

export function searchMobileSettingsPanels(
  query: string,
  isAdmin: boolean,
): readonly SettingsPanelMeta[] {
  return filterPanelsByQuery(getMobileSettingsPanels(isAdmin), query);
}

export function resolveSafeMobilePanel(
  panelId: SettingsPanelId | null,
  visiblePanels: readonly SettingsPanelMeta[],
): SettingsPanelMeta | null {
  if (!panelId) return null;
  return visiblePanels.find((panel) => panel.id === panelId) ?? null;
}

const MIB = 1024 * 1024;
const GIB = 1024 * MIB;
const TIB = 1024 * GIB;

export interface BytePresetOption {
  readonly value: string;
  readonly label: string;
  readonly bytes: number;
}

export const STORAGE_PLAN_PRESET_OPTIONS: readonly BytePresetOption[] = [
  { value: "-1", label: "Not set (Unlimited)", bytes: -1 },
  { value: String(10 * GIB), label: "10 GiB (R2 Free)", bytes: 10 * GIB },
  { value: String(50 * GIB), label: "50 GiB", bytes: 50 * GIB },
  { value: String(100 * GIB), label: "100 GiB", bytes: 100 * GIB },
  { value: String(250 * GIB), label: "250 GiB", bytes: 250 * GIB },
  { value: String(500 * GIB), label: "500 GiB", bytes: 500 * GIB },
  { value: String(1 * TIB), label: "1 TiB", bytes: 1 * TIB },
  { value: String(2 * TIB), label: "2 TiB", bytes: 2 * TIB },
  { value: String(5 * TIB), label: "5 TiB", bytes: 5 * TIB },
];

export const LOCAL_STORAGE_LIMIT_PRESET_OPTIONS: readonly BytePresetOption[] = [
  { value: "-1", label: "Auto (Full host disk)", bytes: -1 },
  { value: String(10 * GIB), label: "10 GiB", bytes: 10 * GIB },
  { value: String(50 * GIB), label: "50 GiB", bytes: 50 * GIB },
  { value: String(100 * GIB), label: "100 GiB", bytes: 100 * GIB },
  { value: String(250 * GIB), label: "250 GiB", bytes: 250 * GIB },
  { value: String(500 * GIB), label: "500 GiB", bytes: 500 * GIB },
  { value: String(1 * TIB), label: "1 TiB", bytes: 1 * TIB },
  { value: String(2 * TIB), label: "2 TiB", bytes: 2 * TIB },
  { value: String(5 * TIB), label: "5 TiB", bytes: 5 * TIB },
];

export const QUOTA_PRESET_OPTIONS: readonly BytePresetOption[] = [
  { value: String(1 * GIB), label: "1 GiB", bytes: 1 * GIB },
  { value: String(5 * GIB), label: "5 GiB", bytes: 5 * GIB },
  { value: String(10 * GIB), label: "10 GiB", bytes: 10 * GIB },
  { value: String(25 * GIB), label: "25 GiB", bytes: 25 * GIB },
  { value: String(50 * GIB), label: "50 GiB", bytes: 50 * GIB },
  { value: String(100 * GIB), label: "100 GiB", bytes: 100 * GIB },
  { value: String(250 * GIB), label: "250 GiB", bytes: 250 * GIB },
  { value: "-1", label: "Unlimited", bytes: -1 },
];

export const MAX_FILE_SIZE_PRESET_OPTIONS: readonly BytePresetOption[] = [
  { value: String(100 * MIB), label: "100 MiB", bytes: 100 * MIB },
  { value: String(512 * MIB), label: "512 MiB", bytes: 512 * MIB },
  { value: String(1 * GIB), label: "1 GiB", bytes: 1 * GIB },
  { value: String(2 * GIB), label: "2 GiB", bytes: 2 * GIB },
  { value: String(5 * GIB), label: "5 GiB", bytes: 5 * GIB },
  { value: String(10 * GIB), label: "10 GiB", bytes: 10 * GIB },
];

export const ARCHIVE_EXTRACT_LIMIT_PRESET_OPTIONS: readonly BytePresetOption[] = [
  { value: String(64 * MIB), label: "64 MiB", bytes: 64 * MIB },
  { value: String(128 * MIB), label: "128 MiB", bytes: 128 * MIB },
  { value: String(256 * MIB), label: "256 MiB", bytes: 256 * MIB },
  { value: String(512 * MIB), label: "512 MiB", bytes: 512 * MIB },
  { value: String(1 * GIB), label: "1 GiB", bytes: 1 * GIB },
  { value: String(2 * GIB), label: "2 GiB", bytes: 2 * GIB },
  { value: String(4 * GIB), label: "4 GiB", bytes: 4 * GIB },
];

export const ARCHIVE_RAR_MAX_PRESET_OPTIONS: readonly BytePresetOption[] = [
  { value: String(25 * MIB), label: "25 MiB", bytes: 25 * MIB },
  { value: String(50 * MIB), label: "50 MiB", bytes: 50 * MIB },
  { value: String(100 * MIB), label: "100 MiB", bytes: 100 * MIB },
  { value: String(150 * MIB), label: "150 MiB", bytes: 150 * MIB },
  { value: String(200 * MIB), label: "200 MiB", bytes: 200 * MIB },
];

export function buildByteSelectorOptions(
  presets: readonly BytePresetOption[],
  currentBytes: number,
  formatCustomLabel: (bytes: number) => string,
): { readonly value: string; readonly label: string }[] {
  const strVal = String(currentBytes);
  const exists = presets.some((preset) => preset.value === strVal);
  const base = presets.map((preset) => ({ value: preset.value, label: preset.label }));
  if (exists) return base;
  return [{ value: strVal, label: formatCustomLabel(currentBytes) }, ...base];
}

export function getInviteStatus(
  invite: AdminInviteDto,
  nowMs = Date.now(),
): { readonly label: string; readonly tone: "active" | "inactive" } {
  if (invite.expiresAt <= nowMs) {
    return { label: "Expired", tone: "inactive" };
  }
  if (invite.usedCount >= invite.maxUses) {
    return { label: "Used up", tone: "inactive" };
  }
  return { label: "Active", tone: "active" };
}

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

const DATE_ONLY_FORMATTER = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

export function formatSettingsDateTime(timestampMs: number): string {
  return DATE_TIME_FORMATTER.format(new Date(timestampMs));
}

export function formatSettingsDate(timestampMs: number): string {
  return DATE_ONLY_FORMATTER.format(new Date(timestampMs));
}
