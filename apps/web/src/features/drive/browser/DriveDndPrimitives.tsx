import { Badge } from "@astryxdesign/core/Badge";
import { Card } from "@astryxdesign/core/Card";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { useDroppable } from "@dnd-kit/core";
import type { NodeDto } from "@vexel/shared";
import type { ReactNode } from "react";
import { FileTypeIcon } from "../../../components/FileTypeIcon";
import { FolderGlyph } from "../../../components/FolderGlyph";

export interface DroppableSidebarTargetProps {
  readonly dropId: string;
  readonly isDisabled: boolean;
  readonly children: ReactNode;
}

/**
 * Wraps a Drive sidebar destination (`My Files`, `Starred`, `Trash`) so dragged
 * items can be moved to root, starred, trashed, or restored with one gesture.
 */
export function DroppableSidebarTarget({
  dropId,
  isDisabled,
  children,
}: DroppableSidebarTargetProps) {
  const { isOver, setNodeRef } = useDroppable({
    id: dropId,
    disabled: isDisabled,
  });

  return (
    <VStack
      ref={setNodeRef}
      data-vexel-sidebar-drop=""
      data-vexel-drop-target={isOver && !isDisabled ? "active" : undefined}
      gap={0}
      width="100%"
    >
      {children}
    </VStack>
  );
}

export interface DroppableBreadcrumbTargetProps {
  readonly dropId: string;
  readonly isDisabled: boolean;
  readonly children: ReactNode;
}

/**
 * Wraps an ancestor breadcrumb segment so dragged Drive items can be dropped
 * directly onto `My Files` or any parent folder in the breadcrumb trail.
 */
export function DroppableBreadcrumbTarget({
  dropId,
  isDisabled,
  children,
}: DroppableBreadcrumbTargetProps) {
  const { isOver, setNodeRef } = useDroppable({
    id: dropId,
    disabled: isDisabled,
  });

  return (
    <HStack
      as="span"
      ref={setNodeRef}
      data-vexel-breadcrumb-drop=""
      data-vexel-drop-target={isOver && !isDisabled ? "active" : undefined}
      vAlign="center"
      gap={0}
    >
      {children}
    </HStack>
  );
}

export interface DriveDragOverlayPillProps {
  readonly nodes: readonly NodeDto[];
}

/**
 * Compact floating drag preview pill rendered inside `@dnd-kit`'s `DragOverlay`.
 */
export function DriveDragOverlayPill({ nodes }: DriveDragOverlayPillProps) {
  const primary = nodes[0];
  if (!primary) return null;
  const count = nodes.length;

  return (
    <Card data-vexel-drag-pill="" variant="default" padding={2}>
      <HStack vAlign="center" gap={2}>
        {primary.type === "FOLDER" ? (
          <FolderGlyph size="sm" />
        ) : (
          <FileTypeIcon fileName={primary.name} mimeType={primary.mimeType} size="sm" />
        )}
        <Text type="label" maxLines={1}>
          {count === 1 ? primary.name : `Move ${count} items`}
        </Text>
        {count > 1 && <Badge variant="info" label={String(count)} />}
      </HStack>
    </Card>
  );
}
