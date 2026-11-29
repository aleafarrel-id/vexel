import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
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
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:8080",
        changeOrigin: true,
      },
    },
  },
});
