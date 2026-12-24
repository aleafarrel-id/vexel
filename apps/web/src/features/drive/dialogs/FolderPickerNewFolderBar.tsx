import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { TextInput } from "@astryxdesign/core/TextInput";
import type { NodeDto } from "@vexel/shared/core";
import { useRef, useState } from "react";
import { FolderGlyph } from "../../../components/FolderGlyph";
import { useCreateFolder } from "../../../lib/queries/nodes.queries";
import { useAppToast } from "../../../lib/toast";
import { useDialogAutoFocus } from "../../../lib/use-dialog-auto-focus";
import { validateFolderNameInput } from "./node-name-validation";

export interface FolderPickerNewFolderBarProps {
  readonly parentId: string | null;
  readonly onCreated: (folder: NodeDto) => void;
  readonly onCancel: () => void;
}

/**
 * Inline folder creation bar inside the Move/Copy folder picker so users can
 * create a destination folder in place without leaving the dialog.
 */
export function FolderPickerNewFolderBar({
  parentId,
  onCreated,
  onCancel,
}: FolderPickerNewFolderBarProps) {
  const [name, setName] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const { mutate: createFolder, isPending } = useCreateFolder();
  const submittingRef = useRef(false);
  const showToast = useAppToast();
  const nameInputRef = useDialogAutoFocus(true);

  const handleSubmit = () => {
    if (submittingRef.current || isPending) return;
    const validation = validateFolderNameInput(name);
    if (!validation.ok) {
      setErrorMessage(validation.error);
      return;
    }
    setErrorMessage(null);
    submittingRef.current = true;
    createFolder(
      { parentId, name: validation.sanitized },
      {
        onSuccess: (created) => {
          showToast({ title: `Created "${created.name}"`, uniqueID: "picker-folder-created" });
          onCreated(created);
        },
        onError: (err) => {
          setErrorMessage(err instanceof Error ? err.message : "Unable to create folder.");
        },
        onSettled: () => {
          submittingRef.current = false;
        },
      },
    );
  };

  return (
    <Card data-vexel-picker-new-folder="" variant="default" padding={3} width="100%">
      <HStack vAlign="start" gap={2} width="100%">
        <VStack paddingBlockStart={1.5}>
          <FolderGlyph size="md" />
        </VStack>
        <VStack data-vexel-picker-new-folder-input="" gap={0}>
          <TextInput
            ref={nameInputRef}
            label="New folder name"
            isLabelHidden
            size="sm"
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
        </VStack>
        <HStack vAlign="center" gap={1.5}>
          <Button
            variant="primary"
            size="sm"
            label="Create"
            isLoading={isPending}
            onClick={handleSubmit}
          />
          <Button
            variant="secondary"
            size="sm"
            label="Cancel"
            isDisabled={isPending}
            onClick={onCancel}
          />
        </HStack>
      </HStack>
    </Card>
  );
}
