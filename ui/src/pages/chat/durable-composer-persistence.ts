import type { ChatAttachment } from "../../lib/chat/chat-types.ts";
import type {
  DurableComposerDraftAttachment,
  DurableComposerDraftScope,
} from "../../lib/chat/composer-draft-store.runtime.ts";
import {
  generateAttachmentId,
  getChatAttachmentBlob,
  releaseChatAttachmentPayloads,
  restoreChatAttachmentPayload,
} from "./attachment-payload-store.ts";

const reportedStorageOwners = new Set<string>();
const durableComposerStore = import("../../lib/chat/composer-draft-store.runtime.ts");

export function durableComposerScopeIdentity(scope: DurableComposerDraftScope): string {
  return JSON.stringify([scope.gatewayOwner, scope.recoveryScope, scope.scopeKey]);
}

export function reportDurableComposerStorageError(
  scope: DurableComposerDraftScope,
  onStorageError: () => void,
) {
  const owner = JSON.stringify([scope.gatewayOwner, scope.recoveryScope]);
  if (reportedStorageOwners.has(owner)) {
    return;
  }
  reportedStorageOwners.add(owner);
  onStorageError();
}

export function chatAttachmentDraftSignature(
  text: string,
  attachments: readonly ChatAttachment[],
): string {
  return JSON.stringify([
    text,
    attachments.map((attachment) => [
      attachment.id,
      attachment.mimeType,
      attachment.fileName ?? "",
      attachment.sizeBytes ?? -1,
      attachment.browserAnnotation ?? null,
    ]),
  ]);
}

export function captureDurableChatAttachments(
  attachments: readonly ChatAttachment[],
): DurableComposerDraftAttachment[] | null {
  const stored: DurableComposerDraftAttachment[] = [];
  for (const attachment of attachments) {
    const blob = getChatAttachmentBlob(attachment);
    if (!blob) {
      return null;
    }
    stored.push({
      blob,
      mimeType: attachment.mimeType,
      ...(attachment.fileName ? { fileName: attachment.fileName } : {}),
      ...(typeof attachment.sizeBytes === "number" ? { sizeBytes: attachment.sizeBytes } : {}),
      ...(attachment.browserAnnotation
        ? { browserAnnotation: { ...attachment.browserAnnotation } }
        : {}),
    });
  }
  return stored;
}

export async function hydrateDurableComposerAttachments(
  stored: readonly DurableComposerDraftAttachment[],
): Promise<ChatAttachment[]> {
  const hydrated: ChatAttachment[] = [];
  try {
    for (const attachment of stored) {
      hydrated.push(
        await restoreChatAttachmentPayload({
          attachment: {
            id: generateAttachmentId(),
            mimeType: attachment.mimeType,
            ...(attachment.fileName ? { fileName: attachment.fileName } : {}),
            ...(typeof attachment.sizeBytes === "number"
              ? { sizeBytes: attachment.sizeBytes }
              : {}),
            ...(attachment.browserAnnotation
              ? { browserAnnotation: { ...attachment.browserAnnotation } }
              : {}),
          },
          blob: attachment.blob,
        }),
      );
    }
    return hydrated;
  } catch (error) {
    releaseChatAttachmentPayloads(hydrated);
    throw error;
  }
}

export async function writeDurableComposerSnapshot(snapshot: {
  scope: DurableComposerDraftScope;
  expectedRevision: number;
  expectedWriteId?: string;
  expectedWriteIds?: readonly string[];
  revision: number;
  text: string;
  storedAttachments: DurableComposerDraftAttachment[] | null;
  writeId: string;
}) {
  const { writeDurableComposerDraft } = await durableComposerStore;
  const payloadUnavailable = snapshot.storedAttachments === null;
  const result = await writeDurableComposerDraft(
    snapshot.scope,
    {
      revision: snapshot.revision,
      text: payloadUnavailable ? "" : snapshot.text,
      attachments: snapshot.storedAttachments ?? [],
    },
    {
      expectedRevision: snapshot.expectedRevision,
      ...(snapshot.expectedWriteId ? { expectedWriteId: snapshot.expectedWriteId } : {}),
      ...(snapshot.expectedWriteIds?.length ? { expectedWriteIds: snapshot.expectedWriteIds } : {}),
      writeId: snapshot.writeId,
    },
  );
  return { result, payloadUnavailable };
}

async function blobsEqual(left: Blob, right: Blob): Promise<boolean> {
  if (left.size !== right.size || left.type !== right.type) {
    return false;
  }
  const [leftBytes, rightBytes] = await Promise.all([left.arrayBuffer(), right.arrayBuffer()]);
  const rightView = new Uint8Array(rightBytes);
  return new Uint8Array(leftBytes).every((byte, index) => byte === rightView[index]);
}

export async function durableComposerDraftMatches(
  draft: { text: string; attachments: DurableComposerDraftAttachment[] },
  text: string,
  attachments: DurableComposerDraftAttachment[] | null,
): Promise<boolean> {
  if (
    attachments === null ||
    draft.text !== text ||
    draft.attachments.length !== attachments.length
  ) {
    return false;
  }
  for (const [index, stored] of draft.attachments.entries()) {
    const current = attachments[index];
    if (
      !current ||
      stored.mimeType !== current.mimeType ||
      stored.fileName !== current.fileName ||
      stored.sizeBytes !== current.sizeBytes ||
      JSON.stringify(stored.browserAnnotation) !== JSON.stringify(current.browserAnnotation) ||
      !(await blobsEqual(stored.blob, current.blob))
    ) {
      return false;
    }
  }
  return true;
}
