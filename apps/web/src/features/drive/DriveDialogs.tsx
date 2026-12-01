import { Button } from "@astryxdesign/core/Button";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import type { NodeDto } from "@vexel/shared";
import { useEffect, useState } from "react";
import { useCreateFolder, useRenameNode } from "../../lib/queries/nodes.queries";
import { useAppToast } from "../../lib/toast";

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
        <HStack hAlign="end" gap={2}>
          <Button
            variant="secondary"
            label="Cancel"
            onClick={() => onOpenChange(false)}
            isDisabled={isPending}
          />
          <Button variant="primary" label="Create" isLoading={isPending} onClick={handleSubmit} />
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
  const [name, setName] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const { mutate: renameNode, isPending } = useRenameNode();
  const showToast = useAppToast();

  useEffect(() => {
    if (node) {
      setName(node.name);
      setErrorMessage(null);
    }
  }, [node]);

  const handleSubmit = () => {
    if (!node) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setErrorMessage("Enter a new name.");
      return;
    }
    if (trimmed === node.name) {
      onClose();
      return;
    }
    setErrorMessage(null);
    renameNode(
      { id: node.id, name: trimmed },
      {
        onSuccess: (updated) => {
          showToast({ title: `Renamed to "${updated.name}"`, uniqueID: "drive-node-renamed" });
          onClose();
        },
        onError: (err) => {
          setErrorMessage(err instanceof Error ? err.message : "Unable to rename item.");
        },
      },
    );
  };

  return (
    <Dialog
      isOpen={node !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      purpose="form"
      width={420}
      padding={0}
    >
      <VStack padding={4}>
        <DialogHeader
          title={node?.type === "FOLDER" ? "Rename folder" : "Rename file"}
          onOpenChange={(open) => {
            if (!open) onClose();
          }}
        />
      </VStack>
      <VStack gap={4} padding={4}>
        <TextInput
          label="Name"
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
        <HStack hAlign="end" gap={2}>
          <Button variant="ghost" label="Cancel" onClick={onClose} isDisabled={isPending} />
          <Button variant="primary" label="Save" isLoading={isPending} onClick={handleSubmit} />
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
  readonly isPending: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

export function ConfirmDeleteDialog({
  isOpen,
  title,
  description,
  confirmLabel,
  isPending,
  onCancel,
  onConfirm,
}: ConfirmDeleteDialogProps) {
  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open && !isPending) onCancel();
      }}
      purpose="info"
      width={420}
      padding={0}
    >
      <VStack padding={4}>
        <DialogHeader
          title={title}
          onOpenChange={(open) => {
            if (!open && !isPending) onCancel();
          }}
        />
      </VStack>
      <VStack gap={4} padding={4}>
        <Text type="body">{description}</Text>
        <HStack hAlign="end" gap={2}>
          <Button variant="ghost" label="Cancel" onClick={onCancel} isDisabled={isPending} />
          <Button
            variant="destructive"
            label={confirmLabel}
            isLoading={isPending}
            onClick={onConfirm}
          />
        </HStack>
      </VStack>
    </Dialog>
  );
}
