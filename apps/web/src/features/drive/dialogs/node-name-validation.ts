import { preserveFileExtension, sanitizeNodeName } from "@vexel/shared/core";

export type FolderNameValidationResult =
  | { readonly ok: true; readonly sanitized: string }
  | { readonly ok: false; readonly error: string };

export type RenameNodeValidationResult =
  | { readonly ok: true; readonly sanitized: string; readonly unchanged: boolean }
  | { readonly ok: false; readonly error: string };

/**
 * Validates a new folder name on the client using the shared backend sanitizer
 * so illegal names (path separators, `..`, BiDi controls, Windows reserved names,
 * unpaired surrogates, >255 chars) are caught inline before any API call.
 */
export function validateFolderNameInput(rawName: string): FolderNameValidationResult {
  const trimmed = rawName.trim();
  if (!trimmed) {
    return { ok: false, error: "Enter a folder name." };
  }
  const result = sanitizeNodeName(trimmed);
  if (!result.ok) {
    return { ok: false, error: result.reason };
  }
  return { ok: true, sanitized: result.name };
}

/**
 * Validates a rename input (preserving locked file extensions) using the shared
 * backend sanitizer before submitting or mutating optimistic caches.
 */
export function validateRenameNodeInput(params: {
  readonly currentName: string;
  readonly nodeType: "FILE" | "FOLDER";
  readonly rawInput: string;
}): RenameNodeValidationResult {
  const trimmed = params.rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: "Enter a new name." };
  }
  const candidate =
    params.nodeType === "FILE" ? preserveFileExtension(params.currentName, trimmed) : trimmed;
  if (candidate === params.currentName) {
    return { ok: true, sanitized: candidate, unchanged: true };
  }
  const result = sanitizeNodeName(candidate);
  if (!result.ok) {
    return { ok: false, error: result.reason };
  }
  return {
    ok: true,
    sanitized: result.name,
    unchanged: result.name === params.currentName,
  };
}
