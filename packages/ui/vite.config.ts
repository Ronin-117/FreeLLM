import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  base: "/admin/",
  build: {
    outDir: "../../dist/ui",
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    proxy: {
      // Admin API calls → gateway
      "/admin/api": { target: "http://localhost:8080", changeOrigin: true },
      // Playground LLM calls → gateway
      "/v1": { target: "http://localhost:8080", changeOrigin: true },
    },
  },
});
