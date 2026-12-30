import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // 5173 is the localhost origin allow-listed for this App's Direct login.
  server: { port: 5173, strictPort: true },
});
