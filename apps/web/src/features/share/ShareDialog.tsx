import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { BottomSheet } from "@astryxdesign/core/BottomSheet";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Divider } from "@astryxdesign/core/Divider";
import { Heading } from "@astryxdesign/core/Heading";
import { Icon } from "@astryxdesign/core/Icon";
import { Skeleton } from "@astryxdesign/core/Skeleton";
import { HStack, VStack } from "@astryxdesign/core/Stack";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import type { NodeDto, ShareDto } from "@vexel/shared/core";
import { useEffect, useMemo, useRef, useState } from "react";
import "../../styles/features/share-workspace.css";
import { FileTypeIcon } from "../../components/FileTypeIcon";
import { FolderGlyph } from "../../components/FolderGlyph";
import { copyTextToClipboard } from "../../lib/clipboard";
import { CheckCircleIcon, CopyIcon, LinkIcon, LockIcon, PeopleIcon } from "../../lib/icons";
import {
  useCreateShare,
  useNodeShares,
  useRevokeShare,
  useUpdateShare,
} from "../../lib/queries/shares.queries";
import { useAppToast } from "../../lib/toast";
import { handleDialogActionsKeyDown, useDialogAutoFocus } from "../../lib/use-dialog-auto-focus";
import { ShareLinkSettingsForm } from "./ShareLinkSettingsForm";
import {
  type ShareFormDraft,
  buildCreateSharePayload,
  buildShareLinkUrl,
  buildUpdateSharePayload,
  createInitialShareDraft,
  formatShareDate,
  getShareStateLabel,
  validateShareDraft,
} from "./share-form";

export type ShareDialogTarget = Pick<NodeDto, "id" | "name" | "type" | "mimeType" | "isShared">;

export interface ShareDialogProps {
  readonly node: ShareDialogTarget | null;
  readonly shareId?: string | null | undefined;
  readonly onClose: () => void;
}

/**
 * OneDrive-inspired share modal connected to `/api/shares`:
 * - Creates, copies, updates, and revokes share links for a selected file or folder.
 * - Keeps user-facing copy calm and jargon-free while enforcing server permissions
 *   (VIEWER/EDITOR, allowDownload, password protection, expiration, download caps).
 */
export function ShareDialog({ node, shareId, onClose }: ShareDialogProps) {
  const isOpen = node !== null;
  const isPhoneViewport = useMediaQuery("(max-width: 639px)");
  const [latchedNode, setLatchedNode] = useState<ShareDialogTarget | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [copiedJustNow, setCopiedJustNow] = useState(false);
  const copiedTimerRef = useRef<number | null>(null);

  const showToast = useAppToast();

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (node) {
      setLatchedNode(node);
      setFormError(null);
      setCopiedJustNow(false);
    }
  }, [node]);

  const activeNode = node ?? latchedNode;
  const isFolder = activeNode?.type === "FOLDER";

  const sharesQuery = useNodeShares(activeNode?.id ?? null, isOpen);
  const activeShare: ShareDto | null =
    (shareId ? sharesQuery.data?.find((item) => item.id === shareId) : undefined) ??
    sharesQuery.data?.[0] ??
    null;

  const [draft, setDraft] = useState<ShareFormDraft>(() => createInitialShareDraft(null, false));
  const lastDraftSyncKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isOpen || !activeNode) {
      lastDraftSyncKeyRef.current = null;
      return;
    }
    const syncKey = `${activeNode.id}:${activeShare?.id ?? "none"}`;
    if (lastDraftSyncKeyRef.current === syncKey) return;
    lastDraftSyncKeyRef.current = syncKey;
    setDraft(createInitialShareDraft(activeShare, activeNode.type === "FOLDER"));
  }, [activeNode, activeShare, isOpen]);

  const { mutate: createShare, isPending: isCreating } = useCreateShare();
  const { mutate: updateShare, isPending: isUpdating } = useUpdateShare();
  const { mutate: revokeShare, isPending: isRevoking } = useRevokeShare();
  const isMutating = isCreating || isUpdating || isRevoking;
  const primaryActionRef = useDialogAutoFocus<HTMLButtonElement>(isOpen && !sharesQuery.isPending);

  const shareUrl = useMemo(
    () => (activeShare ? buildShareLinkUrl(activeShare.token) : ""),
    [activeShare],
  );

  const pendingUpdatePayload = useMemo(() => {
    if (!activeShare) return null;
    return buildUpdateSharePayload(activeShare, draft, Boolean(isFolder));
  }, [activeShare, draft, isFolder]);

  const hasUnsavedChanges = pendingUpdatePayload !== null;

  const handlePatchDraft = (patch: Partial<ShareFormDraft>) => {
    setFormError(null);
    setDraft((prev) => ({ ...prev, ...patch }));
  };

  const handleCopyLink = async (urlToCopy: string) => {
    const ok = await copyTextToClipboard(urlToCopy);
    if (ok) {
      setCopiedJustNow(true);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        setCopiedJustNow(false);
        copiedTimerRef.current = null;
      }, 1800);
      showToast({
        title: "Link copied",
        description: "Anyone with this link can access it according to your settings.",
        uniqueID: "share-link-copied",
      });
    } else {
      showToast({
        type: "error",
        title: "Could not copy link",
        description: "Select the link field and copy it manually.",
      });
    }
  };

  const handleCreateLink = () => {
    if (!activeNode) return;
    const validationError = validateShareDraft(draft, null);
    if (validationError) {
      setFormError(validationError);
      return;
    }

    const payload = buildCreateSharePayload(activeNode.id, draft, isFolder);
    createShare(payload, {
      onSuccess: (created) => {
        const createdUrl = buildShareLinkUrl(created.token);
        void copyTextToClipboard(createdUrl).then((copied) => {
          showToast({
            title: copied ? "Share link created and copied" : "Share link created",
            description: `"${activeNode.name}" is now shared.`,
            uniqueID: "share-created",
          });
        });
      },
      onError: (err) => {
        setFormError(err instanceof Error ? err.message : "Unable to create share link.");
      },
    });
  };

  const handleSaveChanges = () => {
    if (!activeShare || !pendingUpdatePayload) return;
    const validationError = validateShareDraft(draft, activeShare);
    if (validationError) {
      setFormError(validationError);
      return;
    }

    setFormError(null);
    updateShare(
      { id: activeShare.id, input: pendingUpdatePayload },
      {
        onSuccess: (updatedShare) => {
          setDraft(createInitialShareDraft(updatedShare, Boolean(isFolder)));
          showToast({
            title: "Share settings updated",
            uniqueID: "share-updated",
          });
        },
        onError: (err) => {
          setFormError(err instanceof Error ? err.message : "Unable to update share link.");
        },
      },
    );
  };

  const handleStopSharing = () => {
    if (!activeShare || !activeNode) return;
    setFormError(null);
    revokeShare(activeShare.id, {
      onSuccess: () => {
        showToast({
          title: "Stopped sharing",
          description: `The link for "${activeNode.name}" is no longer active.`,
          uniqueID: "share-revoked",
        });
      },
      onError: (err) => {
        setFormError(err instanceof Error ? err.message : "Unable to stop sharing.");
      },
    });
  };

  const shareState = activeShare ? getShareStateLabel(activeShare) : null;
  const isInheritedOnly = Boolean(
    activeNode?.isShared && !activeShare && !sharesQuery.isPending && !isMutating,
  );

  const padX = isPhoneViewport ? 4 : 6;
  const shareContent = activeNode && (
    <VStack data-vexel-share-dialog="" gap={0} width="100%">
      {/* Header */}
      <HStack
        data-vexel-share-dialog-header=""
        vAlign="center"
        gap={3}
        width="100%"
        paddingInline={padX}
        paddingBlockStart={isPhoneViewport ? 4 : 6}
        paddingBlockEnd={3}
      >
        {isFolder ? (
          <FolderGlyph size="lg" />
        ) : (
          <FileTypeIcon fileName={activeNode.name} mimeType={activeNode.mimeType} size="sm" />
        )}
        <VStack data-vexel-truncate-wrap="" gap={0.5} width="100%">
          <Heading level={2} maxLines={1}>
            Share &ldquo;{activeNode.name}&rdquo;
          </Heading>
          <Text type="supporting" size="xsm">
            {activeShare
              ? "Anyone with this link can access this item."
              : "Create a private shareable link with optional protections."}
          </Text>
        </VStack>
      </HStack>

      {/* Scrollable Body */}
      <VStack
        data-vexel-share-dialog-body=""
        gap={4}
        width="100%"
        paddingInline={padX}
        paddingBlock={2}
        isScrollable
      >
        {sharesQuery.isPending ? (
          <VStack gap={3} width="100%">
            <Skeleton width="100%" height={40} />
            <Skeleton width="100%" height={36} index={1} />
            <Skeleton width="75%" height={20} index={2} />
          </VStack>
        ) : sharesQuery.error ? (
          <Banner
            status="error"
            title="Could not load sharing details"
            description={
              sharesQuery.error instanceof Error ? sharesQuery.error.message : "Please try again."
            }
            endContent={
              <Button
                variant="secondary"
                size="sm"
                label="Try again"
                onClick={() => void sharesQuery.refetch()}
              />
            }
          />
        ) : activeShare ? (
          <VStack gap={4} width="100%">
            {/* Active Link Copy Card */}
            <Card variant="muted" padding={3} width="100%">
              <VStack gap={2} width="100%">
                <HStack hAlign="between" vAlign="center" gap={2} wrap="wrap" width="100%">
                  <HStack vAlign="center" gap={1.5}>
                    <Badge
                      variant={shareState?.tone === "active" ? "success" : "warning"}
                      label={shareState?.label ?? "Active"}
                    />
                    {activeShare.requiresPassword && (
                      <Badge
                        variant="neutral"
                        label="Password"
                        icon={<Icon icon={LockIcon} size="xsm" />}
                      />
                    )}
                  </HStack>
                  <Text type="supporting" size="xsm" hasTabularNumbers>
                    {activeShare.maxDownloads !== null
                      ? `${activeShare.downloadCount} / ${activeShare.maxDownloads} downloads`
                      : `${activeShare.downloadCount} ${activeShare.downloadCount === 1 ? "download" : "downloads"}`}
                    {activeShare.expiresAt !== null
                      ? ` · Ends ${formatShareDate(activeShare.expiresAt)}`
                      : ""}
                  </Text>
                </HStack>

                <HStack vAlign="center" gap={2} width="100%">
                  <VStack data-vexel-share-url-input="" gap={0}>
                    <TextInput
                      label="Share link"
                      isLabelHidden
                      size="md"
                      isReadOnly
                      value={shareUrl}
                      width="100%"
                    />
                  </VStack>
                  <Button
                    variant="primary"
                    size="md"
                    label={copiedJustNow ? "Copied" : "Copy link"}
                    icon={<Icon icon={copiedJustNow ? CheckCircleIcon : CopyIcon} size="sm" />}
                    onClick={() => void handleCopyLink(shareUrl)}
                  />
                </HStack>
              </VStack>
            </Card>

            <Divider />

            <ShareLinkSettingsForm
              isFolder={isFolder}
              existingShare={activeShare}
              draft={draft}
              isDisabled={isMutating}
              onChange={handlePatchDraft}
            />
          </VStack>
        ) : (
          <VStack gap={4} width="100%">
            {isInheritedOnly && (
              <Card variant="muted" padding={3} width="100%">
                <HStack vAlign="center" gap={2}>
                  <Icon icon={PeopleIcon} color="accent" size="sm" />
                  <Text type="supporting" size="sm">
                    This item is currently shared through a parent folder. You can also create a
                    dedicated link just for this item below.
                  </Text>
                </HStack>
              </Card>
            )}

            <ShareLinkSettingsForm
              isFolder={isFolder}
              existingShare={null}
              draft={draft}
              isDisabled={isMutating}
              onChange={handlePatchDraft}
            />
          </VStack>
        )}

        {formError && <Banner status="error" title={formError} />}
      </VStack>

      {/* Pinned Footer */}
      <HStack
        data-vexel-share-dialog-footer=""
        hAlign={activeShare ? "between" : "end"}
        vAlign="center"
        gap={2}
        width="100%"
        wrap="wrap"
        paddingInline={padX}
        paddingBlock={4}
        onKeyDown={handleDialogActionsKeyDown}
      >
        {activeShare && (
          <Button
            variant="ghost"
            label="Stop sharing"
            isLoading={isRevoking}
            isDisabled={isCreating || isUpdating}
            onClick={handleStopSharing}
          />
        )}

        <HStack vAlign="center" gap={2}>
          {activeShare ? (
            <>
              {hasUnsavedChanges && (
                <Button
                  variant="primary"
                  label="Save changes"
                  isLoading={isUpdating}
                  isDisabled={isRevoking}
                  onClick={handleSaveChanges}
                />
              )}
              <Button
                ref={primaryActionRef}
                variant={hasUnsavedChanges ? "secondary" : "primary"}
                label="Done"
                isDisabled={isMutating}
                onClick={onClose}
              />
            </>
          ) : (
            <>
              <Button
                ref={primaryActionRef}
                variant="primary"
                label="Create link"
                icon={<Icon icon={LinkIcon} size="sm" />}
                isLoading={isCreating}
                isDisabled={sharesQuery.isPending}
                onClick={handleCreateLink}
              />
              <Button
                variant="secondary"
                label="Cancel"
                isDisabled={isMutating}
                onClick={onClose}
              />
            </>
          )}
        </HStack>
      </HStack>
    </VStack>
  );

  if (isPhoneViewport) {
    return (
      <BottomSheet
        isOpen={isOpen}
        onOpenChange={(open) => {
          if (!open && !isMutating) onClose();
        }}
        purpose={hasUnsavedChanges ? "form" : "info"}
        height="hug"
        padding={0}
        label={activeNode ? `Share "${activeNode.name}"` : "Share"}
      >
        {shareContent}
      </BottomSheet>
    );
  }

  return (
    <Dialog
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open && !isMutating) onClose();
      }}
      purpose={hasUnsavedChanges ? "form" : "info"}
      width={580}
      maxHeight="86dvh"
      padding={0}
      aria-label={activeNode ? `Share "${activeNode.name}"` : "Share"}
    >
      {shareContent}
    </Dialog>
  );
}
