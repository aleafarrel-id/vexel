import { Button } from "@astryxdesign/core/Button";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { TextInput } from "@astryxdesign/core/TextInput";
import { type NodeDto, splitFileNameExtension } from "@vexel/shared/core";
import { useEffect, useRef, useState } from "react";
import {
  useCreatePublicShareFolder,
  useRenamePublicShareNode,
} from "../../lib/queries/public-share.queries";
import { useAppToast } from "../../lib/toast";
import { handleDialogActionsKeyDown, useDialogAutoFocus } from "../../lib/use-dialog-auto-focus";
import {
  validateFolderNameInput,
  validateRenameNodeInput,
} from "../drive/dialogs/node-name-validation";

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
  const submittingRef = useRef(false);
  const openSessionRef = useRef(0);
  const showToast = useAppToast();
  const nameInputRef = useDialogAutoFocus(isOpen);

  useEffect(() => {
    openSessionRef.current += 1;
    if (isOpen) {
      setName("");
      setErrorMessage(null);
      submittingRef.current = false;
    }
  }, [isOpen]);

  const handleCloseIfIdle = (open: boolean) => {
    if (!open && !isPending && !submittingRef.current) {
      onOpenChange(false);
    }
  };

  const handleSubmit = () => {
    if (submittingRef.current || isPending) return;
    const validation = validateFolderNameInput(name);
    if (!validation.ok) {
      setErrorMessage(validation.error);
      return;
    }
    setErrorMessage(null);
    submittingRef.current = true;
    const submittedSession = openSessionRef.current;
    createFolder(
      { parentId, name: validation.sanitized },
      {
        onSuccess: (created) => {
          showToast({ title: `Created "${created.name}"`, uniqueID: "guest-folder-created" });
          if (openSessionRef.current === submittedSession) {
            onOpenChange(false);
          }
        },
        onError: (err) => {
          if (openSessionRef.current === submittedSession) {
            setErrorMessage(err instanceof Error ? err.message : "Unable to create folder.");
          }
        },
        onSettled: () => {
          submittingRef.current = false;
        },
      },
    );
  };

  return (
    <Dialog isOpen={isOpen} onOpenChange={handleCloseIfIdle} purpose="info" width={420} padding={0}>
      <VStack padding={4}>
        <DialogHeader title="New folder" onOpenChange={handleCloseIfIdle} />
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
            onClick={() => handleCloseIfIdle(false)}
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
  const [submittingNodeId, setSubmittingNodeId] = useState<string | null>(null);
  const { mutate: renameNode } = useRenamePublicShareNode(token);
  const submittingRef = useRef(false);
  const openSessionRef = useRef(0);
  const showToast = useAppToast();
  const nameInputRef = useDialogAutoFocus(node !== null, { selectAll: true });

  useEffect(() => {
    openSessionRef.current += 1;
    submittingRef.current = false;
    if (node) {
      setLatchedNode(node);
      setName(node.type === "FILE" ? splitFileNameExtension(node.name).stem : node.name);
      setErrorMessage(null);
    }
  }, [node]);

  const displayNode = node ?? latchedNode;
  const lockedExtension =
    displayNode?.type === "FILE" ? splitFileNameExtension(displayNode.name).extension : "";
  const isSubmittingCurrent =
    node !== null && submittingNodeId !== null && submittingNodeId === node.id;

  const handleCloseIfIdle = (open: boolean) => {
    if (!open && !isSubmittingCurrent) {
      onClose();
    }
  };

  const handleSubmit = () => {
    if (!node || isSubmittingCurrent || submittingRef.current) return;
    const validation = validateRenameNodeInput({
      currentName: node.name,
      nodeType: node.type,
      rawInput: name,
    });
    if (!validation.ok) {
      setErrorMessage(validation.error);
      return;
    }
    if (validation.unchanged) {
      onClose();
      return;
    }

    setErrorMessage(null);
    const targetId = node.id;
    const previousName = node.name;
    const submittedSession = openSessionRef.current;
    submittingRef.current = true;
    setSubmittingNodeId(targetId);

    renameNode(
      { nodeId: targetId, name: validation.sanitized, skipOptimistic: true },
      {
        onSuccess: (updated) => {
          showToast({ title: `Renamed to "${updated.name}"`, uniqueID: "guest-node-renamed" });
          if (openSessionRef.current === submittedSession) {
            onClose();
          }
        },
        onError: (err) => {
          const message = err instanceof Error ? err.message : "Unable to rename item.";
          if (openSessionRef.current === submittedSession) {
            setErrorMessage(message);
          } else {
            showToast({
              type: "error",
              title: `Could not rename "${previousName}"`,
              description: message,
            });
          }
        },
        onSettled: () => {
          submittingRef.current = false;
          setSubmittingNodeId((prev) => (prev === targetId ? null : prev));
        },
      },
    );
  };

  return (
    <Dialog
      isOpen={node !== null}
      onOpenChange={handleCloseIfIdle}
      purpose="form"
      width={420}
      padding={0}
    >
      <VStack padding={4}>
        <DialogHeader
          title={displayNode?.type === "FOLDER" ? "Rename folder" : "Rename file"}
          onOpenChange={handleCloseIfIdle}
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
          isDisabled={isSubmittingCurrent}
          width="100%"
        />
        <HStack hAlign="end" gap={2} onKeyDown={handleDialogActionsKeyDown}>
          <Button
            variant="primary"
            label="Save"
            isLoading={isSubmittingCurrent}
            onClick={handleSubmit}
          />
          <Button
            variant="secondary"
            label="Cancel"
            onClick={() => handleCloseIfIdle(false)}
            isDisabled={isSubmittingCurrent}
          />
        </HStack>
      </VStack>
    </Dialog>
  );
}
