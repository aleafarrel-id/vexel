import type { IconType } from "@astryxdesign/core/Icon";
import {
  FolderIcon,
  FolderSolidIcon,
  LinkBoldIcon,
  LinkIcon,
  StarIcon,
  StarSolidIcon,
  TrashIcon,
  TrashSolidIcon,
} from "../../../lib/icons";

export type DriveDestinationId = "my-files" | "starred" | "shared" | "trash";

export interface DriveDestination {
  readonly id: DriveDestinationId;
  readonly label: string;
  readonly emptyTitle: string;
  readonly emptyDescription: string;
  readonly illustrationSrc: string;
  readonly icon: IconType;
  readonly activeIcon: IconType;
}

export const DRIVE_DESTINATIONS = [
  {
    id: "my-files",
    label: "My Files",
    emptyTitle: "Your drive is ready",
    emptyDescription:
      "Drag files or folders here, or use New in the toolbar above to start organizing your cloud storage.",
    illustrationSrc: "/folder-empty-state.svg",
    icon: FolderIcon,
    activeIcon: FolderSolidIcon,
  },
  {
    id: "starred",
    label: "Starred",
    emptyTitle: "No starred items yet",
    emptyDescription: "Star important files and folders so you can reach them in a single click.",
    illustrationSrc: "/starred-empty-state.svg",
    icon: StarIcon,
    activeIcon: StarSolidIcon,
  },
  {
    id: "shared",
    label: "Shared Links",
    emptyTitle: "No shared links yet",
    emptyDescription:
      "Share any file or folder from My Files to create a link you can manage here.",
    illustrationSrc: "/shared-links-empty-state.svg",
    icon: LinkIcon,
    activeIcon: LinkBoldIcon,
  },
  {
    id: "trash",
    label: "Trash",
    emptyTitle: "Trash is empty",
    emptyDescription: "Items moved to Trash stay recoverable for 30 days before permanent cleanup.",
    illustrationSrc: "/trash-empty-state.svg",
    icon: TrashIcon,
    activeIcon: TrashSolidIcon,
  },
] as const satisfies readonly DriveDestination[];

const DATE_FORMATTER = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

const DATE_TIME_FORMATTER = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export function formatNodeDate(timestampMs: number): string {
  return DATE_FORMATTER.format(timestampMs);
}

export function formatNodeDateTime(timestampMs: number): string {
  return DATE_TIME_FORMATTER.format(timestampMs);
}
