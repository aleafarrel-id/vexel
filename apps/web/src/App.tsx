import { Theme } from "@astryxdesign/core/theme";
import { QueryClientProvider } from "@tanstack/react-query";
import { defaultThemeSlug, themes } from "./astryx-themes";
import { DriveWorkspaceShell } from "./features/drive/DriveWorkspaceShell";
import { queryClient } from "./lib/query-client";

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <Theme theme={themes[defaultThemeSlug]} mode="system">
        <DriveWorkspaceShell />
      </Theme>
    </QueryClientProvider>
  );
}
