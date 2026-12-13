const THUMB_MAX_DIMENSION = 400;
const EXTRACTION_TIMEOUT_MS = 12_000;

/**
 * Decodes a single representative frame from a same-origin streamed video URL
 * into a bounded <=400px WebP/JPEG blob without retaining decoded video buffers.
 */
export function captureVideoPosterBlob(src: string, signal?: AbortSignal): Promise<Blob | null> {
  if (signal?.aborted) {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";

    let settled = false;
    const finish = (blob: Blob | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeoutId);
      signal?.removeEventListener("abort", handleAbort);
      video.pause();
      video.removeAttribute("src");
      video.load();
      resolve(blob);
    };

    const handleAbort = () => finish(null);
    signal?.addEventListener("abort", handleAbort, { once: true });

    const timeoutId = window.setTimeout(() => finish(null), EXTRACTION_TIMEOUT_MS);

    const drawFrame = () => {
      if (signal?.aborted) {
        finish(null);
        return;
      }
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!vw || !vh) {
        finish(null);
        return;
      }
      const scale = Math.min(1, THUMB_MAX_DIMENSION / Math.max(vw, vh));
      const width = Math.max(1, Math.round(vw * scale));
      const height = Math.max(1, Math.round(vh * scale));

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        finish(null);
        return;
      }
      ctx.drawImage(video, 0, 0, width, height);

      canvas.toBlob(
        (webpBlob) => {
          if (webpBlob && webpBlob.size > 0) {
            finish(webpBlob);
            return;
          }
          canvas.toBlob((jpegBlob) => finish(jpegBlob), "image/jpeg", 0.8);
        },
        "image/webp",
        0.78,
      );
    };

    video.addEventListener(
      "loadedmetadata",
      () => {
        if (signal?.aborted) {
          finish(null);
          return;
        }
        const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
        const targetTime = dur > 0 ? Math.min(1, Math.max(0.1, dur * 0.15)) : 0;
        if (targetTime <= 0) {
          video.addEventListener("loadeddata", drawFrame, { once: true });
          return;
        }
        try {
          video.currentTime = targetTime;
        } catch {
          video.addEventListener("loadeddata", drawFrame, { once: true });
        }
      },
      { once: true },
    );

    video.addEventListener("seeked", drawFrame, { once: true });
    video.addEventListener("error", () => finish(null), { once: true });
    video.src = src;
  });
}
