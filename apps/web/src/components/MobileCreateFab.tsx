import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import { IconButton } from "@astryxdesign/core/IconButton";
import { VStack } from "@astryxdesign/core/Stack";
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { FolderIcon, PlusIcon, UploadIcon } from "../lib/icons";
import { FolderGlyph } from "./FolderGlyph";

export interface MobileCreateFabProps {
  readonly onCreateFolder: () => void;
  readonly onUploadFiles: () => void;
  readonly onUploadFolder?: () => void;
  /** True when rendered above the authenticated mobile bottom navigation bar. */
  readonly hasBottomNav?: boolean;
  /** True when the floating UploadQueueCard transfer tray is currently visible. */
  readonly hasActiveTransfers?: boolean;
  /** Automatically closes the speed-dial menu whenever this key changes. */
  readonly resetKey?: string;
}

interface FabSubAction {
  readonly id: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly onClick: () => void;
}

/**
 * Thumb-reachable bottom-right Floating Action Button (FAB) for phone viewports
 * that expands into a staggered speed-dial of create/upload sub-actions.
 * Automatically lifts above the active transfer tray to prevent overlap.
 */
export function MobileCreateFab({
  onCreateFolder,
  onUploadFiles,
  onUploadFolder,
  hasBottomNav = true,
  hasActiveTransfers = false,
  resetKey,
}: MobileCreateFabProps) {
  const [isOpen, setIsOpen] = useState(false);
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const previousResetKeyRef = useRef(resetKey);

  // Close the speed-dial automatically when navigation, tab, or overlay state changes.
  useEffect(() => {
    if (previousResetKeyRef.current !== resetKey) {
      previousResetKeyRef.current = resetKey;
      setIsOpen(false);
    }
  }, [resetKey]);

  const closeMenu = useCallback((restoreFocus = false) => {
    setIsOpen(false);
    if (restoreFocus) {
      const trigger = rootRef.current?.querySelector<HTMLButtonElement>(
        "[data-vexel-mobile-fab-trigger]",
      );
      trigger?.focus();
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeMenu(true);
      }
    };
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [closeMenu, isOpen]);

  const actions = useMemo<readonly FabSubAction[]>(() => {
    const list: FabSubAction[] = [
      {
        id: "new-folder",
        label: "New folder",
        icon: <FolderGlyph size="sm" />,
        onClick: onCreateFolder,
      },
      {
        id: "upload-files",
        label: "Upload files",
        icon: <Icon icon={UploadIcon} size="sm" />,
        onClick: onUploadFiles,
      },
    ];
    if (onUploadFolder) {
      list.push({
        id: "upload-folder",
        label: "Upload folder",
        icon: <Icon icon={FolderIcon} size="sm" />,
        onClick: onUploadFolder,
      });
    }
    return list;
  }, [onCreateFolder, onUploadFiles, onUploadFolder]);

  const handleActionClick = useCallback((action: FabSubAction) => {
    setIsOpen(false);
    action.onClick();
  }, []);

  return (
    <>
      <VStack
        data-vexel-mobile-fab-backdrop=""
        data-open={isOpen ? "true" : "false"}
        aria-hidden="true"
        gap={0}
        onClick={() => closeMenu(false)}
      />
      <VStack
        ref={rootRef}
        data-vexel-mobile-fab=""
        data-open={isOpen ? "true" : "false"}
        data-has-bottom-nav={hasBottomNav ? "true" : "false"}
        data-has-transfers={hasActiveTransfers ? "true" : "false"}
        hAlign="end"
        gap={3}
      >
        <VStack
          id={menuId}
          role="menu"
          aria-label="Create or upload actions"
          aria-hidden={!isOpen || undefined}
          data-vexel-mobile-fab-actions=""
          data-open={isOpen ? "true" : "false"}
          hAlign="end"
          gap={2}
          {...(!isOpen ? { inert: true } : {})}
        >
          {actions.map((action, index) => (
            <VStack
              key={action.id}
              data-vexel-mobile-fab-item=""
              data-index={String(actions.length - 1 - index)}
              gap={0}
            >
              <Button
                role="menuitem"
                data-vexel-mobile-fab-action-btn=""
                variant="secondary"
                size="md"
                elevation="med"
                label={action.label}
                icon={action.icon}
                onClick={() => handleActionClick(action)}
              />
            </VStack>
          ))}
        </VStack>

        <IconButton
          data-vexel-mobile-fab-trigger=""
          data-open={isOpen ? "true" : "false"}
          variant="primary"
          size="lg"
          elevation="high"
          label={isOpen ? "Close create menu" : "Create or upload"}
          aria-expanded={isOpen}
          aria-haspopup="menu"
          aria-controls={menuId}
          icon={<Icon icon={PlusIcon} size="md" />}
          onClick={() => setIsOpen((prev) => !prev)}
        />
      </VStack>
    </>
  );
}
