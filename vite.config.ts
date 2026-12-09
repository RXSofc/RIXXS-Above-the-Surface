import { defineConfig } from "vite";

export default defineConfig({
  // Relatif supaya dist bisa di-host di subfolder (mis. GitHub Pages project site).
  base: "./",
  // Library webgpu-* menemukan foto-fotonya lewat `new URL("./assets/…", import.meta.url)`.
  // Pre-bundling dev Vite akan memindahkan modulnya menjauh dari aset, jadi sajikan apa adanya.
  optimizeDeps: {
    exclude: ["webgpu-biome", "webgpu-trees", "webgpu-grass", "webgpu-rocks", "webgpu-flora"],
  },
  build: { target: "es2022" },
});
