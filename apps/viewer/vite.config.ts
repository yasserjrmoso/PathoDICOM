import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// In development the tile server runs separately; /api is proxied to it so the
// browser sees a single origin (same as behind nginx in the Docker setup).
const apiTarget = process.env.API_PROXY_TARGET ?? "http://localhost:8000";

export default defineConfig({
  plugins: [react()],
  // OpenLayers alone is ~500 kB minified; one chunk is fine for this app
  build: { chunkSizeWarningLimit: 1000 },
  server: {
    port: 5173,
    proxy: { "/api": apiTarget },
  },
  preview: {
    port: 3000,
    proxy: { "/api": apiTarget },
  },
});
