import { type DocumentThumbnailKind, MAX_CLIENT_THUMBNAIL_SOURCE_BYTES } from "@vexel/shared/core";

/**
 * Upper byte bound for background client thumbnail extraction (16 MiB).
 * Larger files skip auto-thumbnailing to save bandwidth/RAM and keep their icon,
 * while remaining viewable on-demand inside the full preview modal.
 */
const MAX_DOCUMENT_THUMBNAIL_BYTES = MAX_CLIENT_THUMBNAIL_SOURCE_BYTES;
const THUMB_MAX_DIMENSION = 400;

export type DocumentThumbnailCaptureOutcome =
  | { readonly kind: "ok"; readonly blob: Blob }
  | { readonly kind: "aborted" }
  | { readonly kind: "too-large" }
  | { readonly kind: "transient-error" }
  | { readonly kind: "unavailable" };

class DocumentTooLargeError extends Error {
  constructor() {
    super("Document exceeds background thumbnail byte limit.");
  }
}

class TransientFetchError extends Error {
  constructor() {
    super("Transient fetch failure while reading document.");
  }
}

function canvasToPosterBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob(
      (webpBlob) => {
        if (webpBlob && webpBlob.size > 0) {
          resolve(webpBlob);
          return;
        }
        canvas.toBlob((jpegBlob) => resolve(jpegBlob), "image/jpeg", 0.8);
      },
      "image/webp",
      0.78,
    );
  });
}

async function bitmapToPosterBlob(bitmap: ImageBitmap): Promise<Blob | null> {
  try {
    const scale = Math.min(1, THUMB_MAX_DIMENSION / Math.max(bitmap.width, bitmap.height, 1));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    // White page backing keeps dark/transparent PDF, Word, and Excel pages crisp in dark theme.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    return await canvasToPosterBlob(canvas);
  } finally {
    bitmap.close();
  }
}

async function fetchBoundedDocumentBytes(
  contentUrl: string,
  expectedSize: number | undefined,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  if (expectedSize !== undefined && expectedSize > MAX_DOCUMENT_THUMBNAIL_BYTES) {
    throw new DocumentTooLargeError();
  }

  let res: Response;
  try {
    res = await fetch(contentUrl, {
      credentials: "include",
      signal,
    });
  } catch (err) {
    if (signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
      throw err;
    }
    throw new TransientFetchError();
  }

  if (!res.ok) {
    throw new TransientFetchError();
  }

  const headerLen = Number(res.headers.get("content-length") ?? 0);
  if (headerLen > MAX_DOCUMENT_THUMBNAIL_BYTES) {
    await res.body?.cancel().catch(() => undefined);
    throw new DocumentTooLargeError();
  }

  if (!res.body) {
    const buf = await res.arrayBuffer();
    if (buf.byteLength > MAX_DOCUMENT_THUMBNAIL_BYTES) {
      throw new DocumentTooLargeError();
    }
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      loaded += value.byteLength;
      if (loaded > MAX_DOCUMENT_THUMBNAIL_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new DocumentTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged.buffer;
}

async function renderPdfFirstPageBlob(
  bytes: ArrayBuffer,
  signal: AbortSignal,
): Promise<Blob | null> {
  const pdfjsLib = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
    "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
    import.meta.url,
  ).toString();

  if (signal.aborted) return null;

  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(bytes) });
  let taskDestroyed = false;
  const destroyTaskOnce = () => {
    if (taskDestroyed) return;
    taskDestroyed = true;
    void loadingTask.destroy();
  };
  const handleAbort = () => {
    destroyTaskOnce();
  };
  signal.addEventListener("abort", handleAbort, { once: true });

  try {
    const doc = await loadingTask.promise;
    if (signal.aborted || doc.numPages < 1) return null;

    const page = await doc.getPage(1);
    try {
      if (signal.aborted) return null;
      const baseViewport = page.getViewport({ scale: 1 });
      const scale = Math.min(
        2,
        THUMB_MAX_DIMENSION / Math.max(baseViewport.width, baseViewport.height, 1),
      );
      const viewport = page.getViewport({ scale });
      const width = Math.max(1, Math.round(viewport.width));
      const height = Math.max(1, Math.round(viewport.height));

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;

      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);

      await page.render({ canvas, canvasContext: ctx, viewport }).promise;
      if (signal.aborted) return null;
      return await canvasToPosterBlob(canvas);
    } finally {
      page.cleanup?.();
    }
  } finally {
    signal.removeEventListener("abort", handleAbort);
    destroyTaskOnce();
  }
}

async function renderPptxFirstSlideBlob(
  bytes: ArrayBuffer,
  signal: AbortSignal,
): Promise<Blob | null> {
  const { PptxPresentation } = await import("@silurus/ooxml/pptx");
  if (signal.aborted) return null;
  const pres = await PptxPresentation.load(bytes, { mode: "worker" });
  try {
    if (signal.aborted || pres.slideCount < 1) return null;
    const bitmap = await pres.renderSlideToBitmap(0, { width: THUMB_MAX_DIMENSION, dpr: 1 });
    return await bitmapToPosterBlob(bitmap);
  } finally {
    pres.destroy();
  }
}

async function renderDocxFirstPageBlob(
  bytes: ArrayBuffer,
  signal: AbortSignal,
): Promise<Blob | null> {
  const { DocxDocument } = await import("@silurus/ooxml/docx");
  if (signal.aborted) return null;
  const doc = await DocxDocument.load(bytes, { mode: "worker" });
  try {
    if (signal.aborted || doc.pageCount < 1) return null;
    const bitmap = await doc.renderPageToBitmap(0, { width: THUMB_MAX_DIMENSION, dpr: 1 });
    return await bitmapToPosterBlob(bitmap);
  } finally {
    doc.destroy();
  }
}

async function renderXlsxFirstSheetBlob(
  bytes: ArrayBuffer,
  signal: AbortSignal,
): Promise<Blob | null> {
  const { XlsxWorkbook } = await import("@silurus/ooxml/xlsx");
  if (signal.aborted) return null;
  const wb = await XlsxWorkbook.load(bytes, { mode: "worker" });
  try {
    if (signal.aborted || wb.sheetCount < 1) return null;
    let firstVisibleIndex = 0;
    for (let i = 0; i < wb.sheetCount; i += 1) {
      if (!wb.isHidden(i)) {
        firstVisibleIndex = i;
        break;
      }
    }
    const bitmap = await wb.renderViewportToBitmap(
      firstVisibleIndex,
      { row: 0, col: 0, rows: 24, cols: 10 },
      { width: THUMB_MAX_DIMENSION, height: Math.round(THUMB_MAX_DIMENSION * 0.75), dpr: 1 },
    );
    return await bitmapToPosterBlob(bitmap);
  } finally {
    wb.destroy();
  }
}

/**
 * Lazily downloads and renders page/slide/sheet #1 of a PDF or Office document into
 * a <=400px WebP/JPEG blob, strictly bounding memory and cleaning up all worker resources.
 */
export async function captureDocumentThumbnailBlob(params: {
  readonly contentUrl: string;
  readonly kind: DocumentThumbnailKind;
  readonly expectedSize?: number | undefined;
  readonly signal: AbortSignal;
}): Promise<DocumentThumbnailCaptureOutcome> {
  try {
    const bytes = await fetchBoundedDocumentBytes(
      params.contentUrl,
      params.expectedSize,
      params.signal,
    );
    if (params.signal.aborted) return { kind: "aborted" };

    let blob: Blob | null = null;
    switch (params.kind) {
      case "pdf":
        blob = await renderPdfFirstPageBlob(bytes, params.signal);
        break;
      case "pptx":
        blob = await renderPptxFirstSlideBlob(bytes, params.signal);
        break;
      case "docx":
        blob = await renderDocxFirstPageBlob(bytes, params.signal);
        break;
      case "xlsx":
        blob = await renderXlsxFirstSheetBlob(bytes, params.signal);
        break;
    }

    if (params.signal.aborted) return { kind: "aborted" };
    if (!blob || blob.size === 0) return { kind: "unavailable" };
    return { kind: "ok", blob };
  } catch (err) {
    if (params.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) {
      return { kind: "aborted" };
    }
    if (err instanceof DocumentTooLargeError) {
      return { kind: "too-large" };
    }
    if (err instanceof TransientFetchError) {
      return { kind: "transient-error" };
    }
    return { kind: "unavailable" };
  }
}
