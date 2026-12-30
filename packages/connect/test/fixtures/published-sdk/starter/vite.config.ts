import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // Wallet login returns only to the registered origin: bind loopback, and fail rather than move.
  server: { host: "localhost", port: 5173, strictPort: true },
});
