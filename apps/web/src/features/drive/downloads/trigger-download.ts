/**
 * Triggers a browser file download via an ephemeral `<a download>` element
 * instead of top-level navigation (`window.location.assign`), so active or
 * paused uploads protected by `beforeunload` never pop a native "Leave site?" prompt.
 */
export function triggerBrowserFileDownload(url: string): void {
  if (typeof document === "undefined") return;
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "";
  anchor.rel = "noopener noreferrer";
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}
