import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
  },
  build: {
    // Keep the AudioWorklet module as a real emitted file. It is under Vite's
    // 4 kB default inline threshold, so it would otherwise be inlined as a
    // `data:` URL — and `audioWorklet.addModule()` loads its argument as a
    // module script, for which `data:` URLs are not allowed. That breaks mic
    // capture in a production build only, which is where you'd notice it last.
    assetsInlineLimit: (filePath) =>
      filePath.endsWith("pcm-recorder-worklet.js") ? false : undefined,
  },
});
