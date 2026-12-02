import { useEffect, useRef, useState } from "react";

/**
 * Copies an offscreen-rendered `ImageBitmap` onto a visible 2D canvas without
 * locking the canvas to a one-shot `bitmaprenderer` context (safe under React
 * re-mounts and StrictMode).
 */
export function paintImageBitmapToCanvas(canvas: HTMLCanvasElement, bitmap: ImageBitmap): void {
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0);
}

export interface OfficeThumbSlotProps {
  readonly index: number;
  readonly width: number;
  readonly height: number;
  readonly scrollRoot: HTMLElement | null;
  readonly isEnabled: boolean;
  readonly renderThumb: (
    canvas: HTMLCanvasElement,
    index: number,
    isCancelled: () => boolean,
  ) => Promise<void>;
}

/**
 * Lazy-rendered canvas thumbnail slot for Office page/slide sidebar rails.
 * Mirrors PdfPageSlot's IntersectionObserver discipline so large decks and
 * documents only rasterize thumbnails near the visible rail viewport.
 */
export function OfficeThumbSlot({
  index,
  width,
  height,
  scrollRoot,
  isEnabled,
  renderThumb,
}: OfficeThumbSlotProps) {
  const slotRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isNearViewport, setIsNearViewport] = useState(false);

  useEffect(() => {
    const el = slotRef.current;
    if (!el || !isEnabled) {
      setIsNearViewport(false);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setIsNearViewport(true);
            observer.disconnect();
            break;
          }
        }
      },
      { root: scrollRoot, rootMargin: "250px 0px", threshold: 0.01 },
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [isEnabled, scrollRoot]);

  useEffect(() => {
    if (!isEnabled || !isNearViewport) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    let cancelled = false;

    void renderThumb(canvas, index, () => cancelled).catch(() => {
      if (cancelled) return;
    });

    return () => {
      cancelled = true;
    };
  }, [index, isEnabled, isNearViewport, renderThumb]);

  return (
    <div
      ref={slotRef}
      data-vexel-pdf-slot="thumb"
      style={{
        width: `${Math.round(width)}px`,
        height: `${Math.round(height)}px`,
      }}
    >
      <canvas
        ref={canvasRef}
        data-vexel-pdf-canvas=""
        style={{
          width: `${Math.round(width)}px`,
          height: `${Math.round(height)}px`,
        }}
      />
    </div>
  );
}
