import { Button } from "@astryxdesign/core/Button";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { type NodeDto, preserveFileExtension, splitFileNameExtension } from "@vexel/shared/core";
import { useEffect, useState } from "react";
import { useCreateFolder, useRenameNode } from "../../../lib/queries/nodes.queries";
import { useAppToast } from "../../../lib/toast";
import { handleDialogActionsKeyDown, useDialogAutoFocus } from "../../../lib/use-dialog-auto-focus";

interface CreateFolderDialogProps {
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly parentId: string | null;
}

export function CreateFolderDialog({ isOpen, onOpenChange, parentId }: CreateFolderDialogProps) {
  const [name, setName] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const { mutate: createFolder, isPending } = useCreateFolder();
  const showToast = useAppToast();
  const nameInputRef = useDialogAutoFocus(isOpen);

  useEffect(() => {
    if (isOpen) {
      setName("");
      setErrorMessage(null);
    }
  }, [isOpen]);

  const handleSubmit = () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setErrorMessage("Enter a folder name.");
      return;
    }
    setErrorMessage(null);
    createFolder(
      { parentId, name: trimmed },
      {
        onSuccess: (created) => {
          showToast({ title: `Created "${created.name}"`, uniqueID: "drive-folder-created" });
          onOpenChange(false);
        },
        onError: (err) => {
          setErrorMessage(err instanceof Error ? err.message : "Unable to create folder.");
        },
      },
    );
  };

  return (
    <Dialog isOpen={isOpen} onOpenChange={onOpenChange} purpose="info" width={420} padding={0}>
      <VStack padding={4}>
        <DialogHeader title="New folder" onOpenChange={onOpenChange} />
      </VStack>
      <VStack gap={4} padding={4}>
        <TextInput
          ref={nameInputRef}
          label="Folder name"
          placeholder="Untitled folder"
          value={name}
          onChange={(val) => {
            setName(val);
            if (errorMessage) setErrorMessage(null);
          }}
          onEnter={handleSubmit}
          status={errorMessage ? { type: "error", message: errorMessage } : undefined}
          hasAutoFocus
          isDisabled={isPending}
          width="100%"
        />
        <HStack hAlign="end" gap={2} onKeyDown={handleDialogActionsKeyDown}>
          <Button variant="primary" label="Create" isLoading={isPending} onClick={handleSubmit} />
          <Button
            variant="secondary"
            label="Cancel"
            onClick={() => onOpenChange(false)}
            isDisabled={isPending}
          />
        </HStack>
      </VStack>
    </Dialog>
  );
}

interface RenameNodeDialogProps {
  readonly node: NodeDto | null;
  readonly onClose: () => void;
}

export function RenameNodeDialog({ node, onClose }: RenameNodeDialogProps) {
  const [latchedNode, setLatchedNode] = useState<NodeDto | null>(null);
  const [name, setName] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const { mutate: renameNode, isPending } = useRenameNode();
  const showToast = useAppToast();
  const nameInputRef = useDialogAutoFocus(node !== null, { selectAll: true });

  useEffect(() => {
    if (node) {
      setLatchedNode(node);
      setName(node.type === "FILE" ? splitFileNameExtension(node.name).stem : node.name);
      setErrorMessage(null);
    }
  }, [node]);

  const displayNode = node ?? latchedNode;
  const lockedExtension =
    displayNode?.type === "FILE" ? splitFileNameExtension(displayNode.name).extension : "";

  const handleSubmit = () => {
    if (!node) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setErrorMessage("Enter a new name.");
      return;
    }
    const finalName = node.type === "FILE" ? preserveFileExtension(node.name, trimmed) : trimmed;
    if (finalName === node.name) {
      onClose();
      return;
    }
    setErrorMessage(null);
    const targetId = node.id;
    onClose();
    renameNode(
      { id: targetId, name: finalName },
      {
        onSuccess: (updated) => {
          showToast({
            title: "Item renamed",
            description: updated.name,
            uniqueID: "drive-node-renamed",
          });
        },
        onError: (err) => {
          showToast({
            type: "error",
            title: "Unable to rename item",
            description: err instanceof Error ? err.message : undefined,
            uniqueID: "drive-node-rename-error",
          });
        },
      },
    );
  };

  return (
    <Dialog
      isOpen={node !== null}
      onOpenChange={(open) => {
        if (!open && !isPending) onClose();
      }}
      purpose="form"
      width={420}
      padding={0}
    >
      <VStack padding={4}>
        <DialogHeader
          title={displayNode?.type === "FOLDER" ? "Rename folder" : "Rename file"}
          onOpenChange={(open) => {
            if (!open && !isPending) onClose();
          }}
        />
      </VStack>
      <VStack gap={4} padding={4}>
        <TextInput
          ref={nameInputRef}
          label="Name"
          description={
            lockedExtension
              ? `Extension ${lockedExtension} is locked and will be kept automatically.`
              : undefined
          }
          value={name}
          onChange={(val) => {
            setName(val);
            if (errorMessage) setErrorMessage(null);
          }}
          onEnter={handleSubmit}
          status={errorMessage ? { type: "error", message: errorMessage } : undefined}
          hasAutoFocus
          isDisabled={isPending}
          width="100%"
        />
        <HStack hAlign="end" gap={2} onKeyDown={handleDialogActionsKeyDown}>
          <Button variant="primary" label="Save" isLoading={isPending} onClick={handleSubmit} />
          <Button variant="secondary" label="Cancel" onClick={onClose} isDisabled={isPending} />
        </HStack>
      </VStack>
    </Dialog>
  );
}

interface ConfirmDeleteDialogProps {
  readonly isOpen: boolean;
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
  readonly confirmVariant?: "destructive" | "primary";
  readonly purpose?: "info" | "form" | "required";
  readonly isPending: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

export function ConfirmDeleteDialog({
  isOpen,
  title,
  description,
  confirmLabel,
  confirmVariant = "destructive",
  purpose,
  isPending,
  onCancel,
  onConfirm,
}: ConfirmDeleteDialogProps) {
  const [latchedCopy, setLatchedCopy] = useState({ title, description, confirmLabel });
  // Always focus Cancel by default on confirmation dialogs so accidental Enter never triggers trash/delete
  const cancelButtonRef = useDialogAutoFocus<HTMLButtonElement>(isOpen);

  useEffect(() => {
    if (isOpen) {
      setLatchedCopy({ title, description, confirmLabel });
    }
  }, [confirmLabel, description, isOpen, title]);

  const copy = isOpen ? { title, description, confirmLabel } : latchedCopy;
  const resolvedPurpose = purpose ?? (confirmVariant === "destructive" ? "form" : "info");

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open && !isPending) onCancel();
      }}
      purpose={resolvedPurpose}
      width={420}
      padding={0}
    >
      <VStack padding={4}>
        <DialogHeader
          title={copy.title}
          onOpenChange={(open) => {
            if (!open && !isPending) onCancel();
          }}
        />
      </VStack>
      <VStack gap={4} padding={4}>
        <Text type="body">{copy.description}</Text>
        <HStack hAlign="end" gap={2} onKeyDown={handleDialogActionsKeyDown}>
          <Button
            variant={confirmVariant}
            label={copy.confirmLabel}
            isLoading={isPending}
            onClick={onConfirm}
          />
          <Button
            ref={cancelButtonRef}
            variant="secondary"
            label="Cancel"
            onClick={onCancel}
            isDisabled={isPending}
          />
        </HStack>
      </VStack>
    </Dialog>
  );
}
