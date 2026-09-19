import "dotenv/config";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolveDashboardPorts } from "../src/config/ports.js";

// Same port rules as the API server, so a worktree's dev server and its API line up without any flags.
const ports = resolveDashboardPorts();

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: ports.web,
    strictPort: true,
    proxy: { "/api": `http://127.0.0.1:${ports.api}` },
  },
  build: { outDir: "dist", emptyOutDir: true, sourcemap: true },
});
