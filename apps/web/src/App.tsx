import { LayerProvider } from "@astryxdesign/core/Layer";
import { LinkProvider } from "@astryxdesign/core/Link";
import { useMediaQuery } from "@astryxdesign/core/hooks";
import { Theme } from "@astryxdesign/core/theme";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { useEffect } from "react";
import { defaultThemeSlug, themes } from "./astryx-themes";
import { RouterLink } from "./components/RouterLink";
import { queryClient } from "./lib/query-client";
import { router } from "./router";
import { useThemeStore } from "./stores/theme.store";

export function App() {
  const resolvedMode = useThemeStore((s) => s.resolvedMode);
  const syncSystemMode = useThemeStore((s) => s.syncSystemMode);
  const isPhoneViewport = useMediaQuery("(max-width: 639px)");

  useEffect(() => {
    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const handleChange = () => syncSystemMode();
    mediaQuery.addEventListener("change", handleChange);
    return () => mediaQuery.removeEventListener("change", handleChange);
  }, [syncSystemMode]);

  // Global OS file-drop navigation guard: dropping files anywhere outside an active upload
  // dropzone (e.g. Trash, Starred, Search, Shared Links, Public Share VIEWER, sidebar/chrome)
  // must NEVER let the browser navigate away to `file://...` and destroy active transfers.
  useEffect(() => {
    const hasExternalFiles = (event: globalThis.DragEvent): boolean => {
      const types = event.dataTransfer?.types;
      return Boolean(types && Array.from(types).includes("Files"));
    };
    const handleWindowDragOver = (event: globalThis.DragEvent) => {
      if (!hasExternalFiles(event) || event.defaultPrevented) return;
      event.preventDefault();
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = "none";
      }
    };
    const handleWindowDrop = (event: globalThis.DragEvent) => {
      if (!hasExternalFiles(event) || event.defaultPrevented) return;
      event.preventDefault();
    };
    window.addEventListener("dragover", handleWindowDragOver);
    window.addEventListener("drop", handleWindowDrop);
    return () => {
      window.removeEventListener("dragover", handleWindowDragOver);
      window.removeEventListener("drop", handleWindowDrop);
    };
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <Theme theme={themes[defaultThemeSlug]} mode={resolvedMode}>
        <LayerProvider
          toast={{
            position: isPhoneViewport ? "topEnd" : "bottomEnd",
            maxVisible: isPhoneViewport ? 2 : 4,
          }}
        >
          <LinkProvider component={RouterLink}>
            <RouterProvider router={router} />
          </LinkProvider>
        </LayerProvider>
      </Theme>
    </QueryClientProvider>
  );
}
