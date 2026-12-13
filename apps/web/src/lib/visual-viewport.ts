const KEYBOARD_THRESHOLD_PX = 80;

/**
 * Keeps `--vexel-visual-vh`, `--vexel-keyboard-inset`, and `html[data-keyboard-open]`
 * synchronized with `window.visualViewport` on browsers where virtual keyboards shrink
 * the visual viewport without resizing `100dvh` (such as iOS Safari).
 */
export function installVisualViewportKeyboardSync(): () => void {
  if (typeof window === "undefined" || !window.visualViewport) {
    return () => undefined;
  }

  const viewport = window.visualViewport;
  const root = document.documentElement;
  let rafId = 0;

  const sync = () => {
    rafId = 0;
    const inset = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
    if (inset > KEYBOARD_THRESHOLD_PX) {
      root.dataset.keyboardOpen = "true";
      root.style.setProperty("--vexel-visual-vh", `${Math.round(viewport.height)}px`);
      root.style.setProperty("--vexel-keyboard-inset", `${Math.round(inset)}px`);
    } else {
      delete root.dataset.keyboardOpen;
      root.style.removeProperty("--vexel-visual-vh");
      root.style.removeProperty("--vexel-keyboard-inset");
    }
  };

  const scheduleSync = () => {
    if (rafId !== 0) return;
    rafId = window.requestAnimationFrame(sync);
  };

  sync();
  viewport.addEventListener("resize", scheduleSync);
  viewport.addEventListener("scroll", scheduleSync);

  return () => {
    if (rafId !== 0) {
      window.cancelAnimationFrame(rafId);
    }
    viewport.removeEventListener("resize", scheduleSync);
    viewport.removeEventListener("scroll", scheduleSync);
    delete root.dataset.keyboardOpen;
    root.style.removeProperty("--vexel-visual-vh");
    root.style.removeProperty("--vexel-keyboard-inset");
  };
}
