import { HStack, VStack } from "@astryxdesign/core/Stack";
import { NodePreview } from "../../../components/NodePreview";
import {
  type DriveDndProviderProps,
  type DriveTableRowDndMountProps,
  type DriveTileDndWrapProps,
  type DroppableBreadcrumbTargetProps,
  type DroppableSidebarTargetProps,
  useDriveDndRuntime,
} from "./drive-dnd-loader";

export type {
  DndUniqueId,
  DriveDndProviderProps,
  DriveDndRuntimeImpl,
  DriveTableRowDndMountProps,
  DriveTileDndWrapProps,
  DroppableBreadcrumbTargetProps,
  DroppableSidebarTargetProps,
  RowDndListeners,
} from "./drive-dnd-loader";
export { loadDriveDndRuntimeIfDesktop, useDriveDndRuntime } from "./drive-dnd-loader";

/**
 * Wraps the Drive shell in `@dnd-kit`'s `DndContext` + `DragOverlay` only on desktop
 * once the lazy DnD runtime is loaded; renders children directly on mobile/touch.
 */
export function DriveDndProvider({
  isEnabled,
  ...props
}: DriveDndProviderProps & { readonly isEnabled: boolean }) {
  const runtime = useDriveDndRuntime();
  if (!isEnabled || !runtime) {
    return <>{props.children}</>;
  }
  const Provider = runtime.Provider;
  return <Provider {...props} />;
}

/**
 * Wraps a Drive sidebar destination (`My Files`, `Starred`, `Trash`) so dragged
 * items can be moved to root, starred, trashed, or restored on desktop.
 */
export function DroppableSidebarTarget(props: DroppableSidebarTargetProps) {
  const runtime = useDriveDndRuntime();
  if (props.isDisabled || !runtime) {
    return (
      <VStack data-vexel-sidebar-drop="" gap={0} width="100%">
        {props.children}
      </VStack>
    );
  }
  const Impl = runtime.DroppableSidebarTarget;
  return <Impl {...props} />;
}

/**
 * Wraps an ancestor breadcrumb segment so dragged Drive items can be dropped
 * directly onto `My Files` or any parent folder in the breadcrumb trail on desktop.
 */
export function DroppableBreadcrumbTarget(props: DroppableBreadcrumbTargetProps) {
  const runtime = useDriveDndRuntime();
  if (props.isDisabled || !runtime) {
    return (
      <HStack as="span" data-vexel-breadcrumb-drop="" vAlign="center" gap={0}>
        {props.children}
      </HStack>
    );
  }
  const Impl = runtime.DroppableBreadcrumbTarget;
  return <Impl {...props} />;
}

/**
 * Attaches desktop `@dnd-kit` draggable & droppable hooks to the enclosing table row,
 * falling back to a plain `<NodePreview>` on mobile/touch or while DnD is disabled.
 */
export function DriveTableRowDndMount(props: DriveTableRowDndMountProps) {
  const runtime = useDriveDndRuntime();
  if (!runtime) {
    return (
      <VStack gap={0} hAlign="center" vAlign="center">
        <NodePreview node={props.node} size="sm" />
      </VStack>
    );
  }
  const Impl = runtime.TableRowDndMount;
  return <Impl {...props} />;
}

/**
 * Wraps a Drive tile card with desktop `@dnd-kit` draggable/droppable hooks when loaded.
 */
export function DriveTileDndWrap(props: DriveTileDndWrapProps) {
  const runtime = useDriveDndRuntime();
  if (!runtime) {
    return <>{props.children}</>;
  }
  const Impl = runtime.TileDndWrap;
  return <Impl {...props} />;
}
