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
          if (id.includes("@tanstack/")) {
            return "vendor-tanstack";
          }
          if (id.includes("@astryxdesign/") || id.includes("@stylexjs/")) {
            return "vendor-astryx";
          }
          if (id.includes("react-icons/")) {
            return "vendor-icons";
          }
          if (id.includes("/zod/")) {
            return "vendor-zod";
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
