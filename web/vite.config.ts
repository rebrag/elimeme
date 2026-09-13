import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const API_PORT = process.env["DASHBOARD_PORT"] ?? "4780";

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: { "/api": `http://127.0.0.1:${API_PORT}` },
  },
  build: { outDir: "dist", emptyOutDir: true, sourcemap: true },
});
