import { VStack } from "@astryxdesign/core/Stack";
import { type PDFDocumentProxy, TextLayer } from "pdfjs-dist/legacy/build/pdf.mjs";
import { useEffect, useRef, useState } from "react";

export interface PdfPageSlotProps {
  readonly pdfDoc: PDFDocumentProxy;
  readonly pageNumber: number;
  readonly scale: number;
  readonly placeholderWidth: number;
  readonly placeholderHeight: number;
  readonly scrollRoot: HTMLElement | null;
  readonly rootMargin: string;
  readonly variant: "page" | "thumb";
  readonly isEnabled?: boolean | undefined;
}

/**
 * Virtualized/lazy PDF page canvas + selectable text overlay (for full pages).
 * Uses IntersectionObserver so only pages near the visible viewport allocate
 * GPU/canvas and text-layer DOM; off-screen pages drop back to placeholders.
 */
export function PdfPageSlot({
  pdfDoc,
  pageNumber,
  scale,
  placeholderWidth,
  placeholderHeight,
  scrollRoot,
  rootMargin,
  variant,
  isEnabled = true,
}: PdfPageSlotProps) {
  const slotRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const [isNearViewport, setIsNearViewport] = useState(pageNumber <= 2);
  const [renderedSize, setRenderedSize] = useState<{
    width: number;
    height: number;
    scale: number;
    doc: PDFDocumentProxy;
  } | null>(null);

  useEffect(() => {
    if (!isEnabled) return;
    const el = slotRef.current;
    if (!el) return;

    const renderObserver = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        setIsNearViewport(entry.isIntersecting);
      },
      { root: scrollRoot, rootMargin, threshold: 0.01 },
    );
    renderObserver.observe(el);

    return () => {
      renderObserver.disconnect();
    };
  }, [isEnabled, rootMargin, scrollRoot]);

  useEffect(() => {
    if (!isEnabled || !isNearViewport || !canvasRef.current) return;

    let cancelled = false;
    let renderTask: { cancel(): void; promise: Promise<void> } | null = null;
    let textLayerTask: TextLayer | null = null;
    const textContainer = textLayerRef.current;

    void pdfDoc
      .getPage(pageNumber)
      .then(async (page) => {
        if (cancelled || !canvasRef.current) return;
        const canvas = canvasRef.current;
        const context = canvas.getContext("2d");
        if (!context) return;

        const isMobile = typeof window !== "undefined" && window.innerWidth < 640;
        const maxDpr = variant === "thumb" || isMobile ? 1.5 : 2;
        const dpr = Math.min(window.devicePixelRatio || 1, maxDpr);
        const viewport = page.getViewport({ scale });
        const cssWidth = Math.max(1, Math.floor(viewport.width));
        const cssHeight = Math.max(1, Math.floor(viewport.height));

        canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
        canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
        canvas.style.width = `${cssWidth}px`;
        canvas.style.height = `${cssHeight}px`;
        setRenderedSize((prev) =>
          prev &&
          prev.width === cssWidth &&
          prev.height === cssHeight &&
          prev.scale === scale &&
          prev.doc === pdfDoc
            ? prev
            : { width: cssWidth, height: cssHeight, scale, doc: pdfDoc },
        );

        const task = page.render({
          canvas,
          canvasContext: context,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        renderTask = task;

        if (variant === "page" && textContainer) {
          textContainer.replaceChildren();
          textContainer.style.setProperty("--total-scale-factor", String(viewport.scale));
          const textLayer = new TextLayer({
            textContentSource: page.streamTextContent(),
            container: textContainer,
            viewport,
          });
          textLayerTask = textLayer;
          await Promise.all([task.promise, textLayer.render()]);
          return;
        }

        await task.promise;
      })
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof Error && err.name === "RenderingCancelledException") return;
      });

    return () => {
      cancelled = true;
      renderTask?.cancel();
      textLayerTask?.cancel();
      textContainer?.replaceChildren();
    };
  }, [isEnabled, isNearViewport, pageNumber, pdfDoc, scale, variant]);

  const validRenderedSize =
    renderedSize && renderedSize.scale === scale && renderedSize.doc === pdfDoc
      ? renderedSize
      : null;
  const width = validRenderedSize?.width ?? Math.round(placeholderWidth);
  const height = validRenderedSize?.height ?? Math.round(placeholderHeight);

  return (
    <VStack
      ref={slotRef}
      data-vexel-pdf-slot={variant}
      data-rendered={validRenderedSize ? "true" : undefined}
      data-page-number={pageNumber}
      gap={0}
      width={width}
      height={height}
    >
      {isEnabled && isNearViewport && (
        <>
          <canvas ref={canvasRef} data-vexel-pdf-canvas={variant} />
          {variant === "page" && <VStack ref={textLayerRef} className="textLayer" />}
        </>
      )}
    </VStack>
  );
}
