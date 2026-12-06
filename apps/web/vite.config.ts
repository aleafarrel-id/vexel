import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const API_PROXY = {
  "/api": {
    target: "http://127.0.0.1:8080",
    changeOrigin: false,
  },
};

export default defineConfig({
  plugins: [react()],
  optimizeDeps: {
    // Keep @silurus/ooxml out of esbuild pre-bundling so its relative
    // `new URL("*_parser_bg.wasm", import.meta.url)` asset paths resolve in dev.
    exclude: [
      "@silurus/ooxml",
      "@silurus/ooxml/docx",
      "@silurus/ooxml/xlsx",
      "@silurus/ooxml/pptx",
    ],
  },
  resolve: {
    dedupe: ["react", "react-dom"],
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (id.includes("/react/") || id.includes("/react-dom/") || id.includes("/scheduler/")) {
            return "vendor-react";
          }
          if (
            id.includes("@tanstack/react-router") ||
            id.includes("@tanstack/router-core") ||
            id.includes("@tanstack/react-query") ||
            id.includes("@tanstack/query-core") ||
            id.includes("@tanstack/history") ||
            id.includes("@tanstack/store")
          ) {
            return "vendor-tanstack";
          }
          if (id.includes("@stylexjs/") || id.includes("@astryxdesign/theme-")) {
            return "vendor-stylex-theme";
          }
        },
      },
    },
  },
  server: {
    host: true,
    port: 5173,
    proxy: API_PROXY,
  },
  preview: {
    host: true,
    port: 4173,
    proxy: API_PROXY,
  },
});
