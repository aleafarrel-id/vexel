import { Card } from "@astryxdesign/core/Card";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import {
  DndContext,
  type DragEndEvent,
  DragOverlay,
  type DragStartEvent,
  type Modifier,
  MouseSensor,
  pointerWithin,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import type { NodeDto } from "@vexel/shared/core";
import { type MouseEvent, useCallback, useEffect, useRef } from "react";
import { FileTypeIcon } from "../../../components/FileTypeIcon";
import { FolderGlyph } from "../../../components/FolderGlyph";
import { NodePreview } from "../../../components/NodePreview";
import { toDragNodeId, toDropFolderId } from "./drive-dnd";
import type {
  DriveDndProviderProps,
  DriveDndRuntimeImpl,
  DriveTableRowDndMountProps,
  DriveTileDndWrapProps,
  DroppableBreadcrumbTargetProps,
  DroppableSidebarTargetProps,
} from "./drive-dnd-loader";

const DND_IGNORE_TILE_TARGET_SELECTOR = 'input, label, [role="checkbox"]';
const DRAG_PILL_ESTIMATED_HEIGHT_PX = 40;
const DRAG_PILL_CURSOR_OFFSET_X_PX = 16;

/**
 * Anchors the compact drag pill directly under the pointer regardless of how
 * wide the source table row or tile card is.
 */
const snapPillToCursor: Modifier = ({
  activatorEvent,
  activeNodeRect,
  overlayNodeRect,
  transform,
}) => {
  if (
    !activatorEvent ||
    !activeNodeRect ||
    !("clientX" in activatorEvent) ||
    !("clientY" in activatorEvent) ||
    typeof activatorEvent.clientX !== "number" ||
    typeof activatorEvent.clientY !== "number"
  ) {
    return transform;
  }

  const pillHeight = overlayNodeRect?.height ?? DRAG_PILL_ESTIMATED_HEIGHT_PX;
  const offsetX = activatorEvent.clientX - activeNodeRect.left;
  const offsetY = activatorEvent.clientY - activeNodeRect.top;

  return {
    ...transform,
    x: transform.x + offsetX - DRAG_PILL_CURSOR_OFFSET_X_PX,
    y: transform.y + offsetY - pillHeight / 2,
  };
};

const DRAG_OVERLAY_MODIFIERS: readonly Modifier[] = [snapPillToCursor];

function DriveDragOverlayPill({ nodes }: { readonly nodes: readonly NodeDto[] }) {
  const primary = nodes[0];
  if (!primary) return null;
  const count = nodes.length;

  return (
    <Card data-vexel-drag-pill="" variant="default" padding={2}>
      <HStack vAlign="center" gap={2} wrap="nowrap">
        {primary.type === "FOLDER" ? (
          <FolderGlyph size="sm" />
        ) : (
          <FileTypeIcon fileName={primary.name} mimeType={primary.mimeType} size="sm" />
        )}
        <Text type="label" maxLines={1}>
          {count === 1 ? primary.name : `Move ${count} items`}
        </Text>
      </HStack>
    </Card>
  );
}

function DesktopDndProvider({
  activeDragNodes,
  onDragStart,
  onDragEnd,
  onDragCancel,
  children,
}: DriveDndProviderProps) {
  // Use MouseSensor only so touch devices and DevTools mobile emulation keep
  // 100% compositor-accelerated native scrolling (TouchSensor registers a global
  // non-passive window touchmove listener that blocks touch scrolling).
  const sensors = useSensors(
    useSensor(MouseSensor, {
      activationConstraint: { distance: 8 },
    }),
  );

  const handleDragStart = (event: DragStartEvent) => {
    onDragStart(event.active.id);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    onDragEnd(event.over?.id);
  };

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={pointerWithin}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={onDragCancel}
    >
      {children}
      <DragOverlay dropAnimation={null} modifiers={[...DRAG_OVERLAY_MODIFIERS]}>
        {activeDragNodes.length > 0 ? <DriveDragOverlayPill nodes={activeDragNodes} /> : null}
      </DragOverlay>
    </DndContext>
  );
}

function DesktopDroppableSidebarTarget({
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

function DesktopDroppableBreadcrumbTarget({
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

function DesktopTableRowDndMount({
  node,
  isDropDisabled,
  listenersMapRef,
}: DriveTableRowDndMountProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canDrop = node.type === "FOLDER" && !isDropDisabled;

  const {
    setNodeRef: setDragRef,
    listeners,
    isDragging,
  } = useDraggable({
    id: toDragNodeId(node.id),
  });

  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: toDropFolderId(node.id),
    disabled: !canDrop,
  });

  useEffect(() => {
    const tr = hostRef.current?.closest("tr") ?? null;
    setDragRef(tr);
    setDropRef(tr);
    return () => {
      setDragRef(null);
      setDropRef(null);
    };
  }, [setDragRef, setDropRef]);

  useEffect(() => {
    const tr = hostRef.current?.closest("tr");
    if (!tr) return;
    if (isDragging) {
      tr.dataset.vexelDragging = "true";
    } else {
      delete tr.dataset.vexelDragging;
    }
    if (isOver && canDrop) {
      tr.dataset.vexelDropTarget = "active";
    } else {
      delete tr.dataset.vexelDropTarget;
    }
    return () => {
      delete tr.dataset.vexelDragging;
      delete tr.dataset.vexelDropTarget;
    };
  }, [canDrop, isDragging, isOver]);

  useEffect(() => {
    const map = listenersMapRef.current;
    const onMouseDown = listeners?.onMouseDown as
      | ((event: MouseEvent<HTMLElement>) => void)
      | undefined;
    if (onMouseDown) {
      map.set(node.id, { onMouseDown });
    } else {
      map.delete(node.id);
    }
    return () => {
      map.delete(node.id);
    };
  }, [listeners, listenersMapRef, node.id]);

  return (
    <VStack ref={hostRef} gap={0} hAlign="center" vAlign="center">
      <NodePreview node={node} size="sm" />
    </VStack>
  );
}

function DesktopTileDndWrap({ nodeId, canDrop, children }: DriveTileDndWrapProps) {
  const {
    setNodeRef: setDragRef,
    listeners,
    isDragging,
  } = useDraggable({
    id: toDragNodeId(nodeId),
  });

  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: toDropFolderId(nodeId),
    disabled: !canDrop,
  });

  const setCombinedRef = useCallback(
    (el: HTMLElement | null) => {
      setDragRef(el);
      setDropRef(el);
    },
    [setDragRef, setDropRef],
  );

  const handleTileMouseDown = (event: MouseEvent<HTMLElement>) => {
    if (event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest(DND_IGNORE_TILE_TARGET_SELECTOR)) {
      return;
    }
    const handler = listeners?.onMouseDown as ((evt: MouseEvent<HTMLElement>) => void) | undefined;
    handler?.(event);
  };

  return (
    <VStack
      ref={setCombinedRef}
      data-vexel-tile-dnd-wrap=""
      data-vexel-draggable="true"
      data-vexel-dragging={isDragging ? "true" : undefined}
      data-vexel-drop-target={isOver && canDrop ? "active" : undefined}
      gap={0}
      height="100%"
      onMouseDown={handleTileMouseDown}
    >
      {children}
    </VStack>
  );
}

export const desktopDriveDndRuntime: DriveDndRuntimeImpl = {
  Provider: DesktopDndProvider,
  DroppableSidebarTarget: DesktopDroppableSidebarTarget,
  DroppableBreadcrumbTarget: DesktopDroppableBreadcrumbTarget,
  TableRowDndMount: DesktopTableRowDndMount,
  TileDndWrap: DesktopTileDndWrap,
};
