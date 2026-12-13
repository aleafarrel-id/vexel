import { Button } from "@astryxdesign/core/Button";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { TextInput } from "@astryxdesign/core/TextInput";
import { type NodeDto, preserveFileExtension, splitFileNameExtension } from "@vexel/shared/core";
import { useEffect, useState } from "react";
import {
  useCreatePublicShareFolder,
  useRenamePublicShareNode,
} from "../../lib/queries/public-share.queries";
import { useAppToast } from "../../lib/toast";
import { handleDialogActionsKeyDown, useDialogAutoFocus } from "../../lib/use-dialog-auto-focus";

export function GuestCreateFolderDialog({
  token,
  isOpen,
  onOpenChange,
  parentId,
}: {
  readonly token: string;
  readonly isOpen: boolean;
  readonly onOpenChange: (isOpen: boolean) => void;
  readonly parentId: string | null;
}) {
  const [name, setName] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const { mutate: createFolder, isPending } = useCreatePublicShareFolder(token);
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
          showToast({ title: `Created "${created.name}"`, uniqueID: "guest-folder-created" });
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

export function GuestRenameDialog({
  token,
  node,
  onClose,
}: {
  readonly token: string;
  readonly node: NodeDto | null;
  readonly onClose: () => void;
}) {
  const [latchedNode, setLatchedNode] = useState<NodeDto | null>(null);
  const [name, setName] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const { mutate: renameNode } = useRenamePublicShareNode(token);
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
    const previousName = node.name;
    onClose();
    renameNode(
      { nodeId: targetId, name: finalName },
      {
        onSuccess: (updated) => {
          showToast({ title: `Renamed to "${updated.name}"`, uniqueID: "guest-node-renamed" });
        },
        onError: (err) => {
          showToast({
            type: "error",
            title: `Could not rename "${previousName}"`,
            description: err instanceof Error ? err.message : "Unable to rename item.",
          });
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
      purpose="info"
      width={420}
      padding={0}
    >
      <VStack padding={4}>
        <DialogHeader
          title={displayNode?.type === "FOLDER" ? "Rename folder" : "Rename file"}
          onOpenChange={(open) => {
            if (!open) onClose();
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
          width="100%"
        />
        <HStack hAlign="end" gap={2} onKeyDown={handleDialogActionsKeyDown}>
          <Button variant="primary" label="Save" onClick={handleSubmit} />
          <Button variant="secondary" label="Cancel" onClick={onClose} />
        </HStack>
      </VStack>
    </Dialog>
  );
}
