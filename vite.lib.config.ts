import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";

// Library build of the design system (src/ui) for design-sync consumption.
// Produces an ESM bundle that exports every component from the barrel, plus a
// single extracted stylesheet. React is externalized — the host (or the
// design-sync bundle's _vendor/) provides it.
export default defineConfig({
  plugins: [react()],
  // don't copy the app's public/ assets into the library output
  publicDir: false,
  build: {
    outDir: "dist-ui",
    emptyOutDir: true,
    cssCodeSplit: false,
    lib: {
      entry: resolve(__dirname, "src/ui/index.ts"),
      formats: ["es"],
      fileName: () => "index.es.js",
      cssFileName: "style",
    },
    rollupOptions: {
      external: ["react", "react-dom", "react/jsx-runtime"],
    },
  },
});
