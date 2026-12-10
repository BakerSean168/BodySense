import { defineConfig } from "vite";
import path from "node:path";
import { createBodySenseViteConfig } from "./vite.config";

export default defineConfig((env) => {
  const config = createBodySenseViteConfig(env);
  return {
    ...config,
    base: "./",
    publicDir: false,
    resolve: {
      ...config.resolve,
      alias: {
        ...config.resolve?.alias,
        // Embedded diagnostics must not initialize auth or contact the old API.
        "@/lib/clientDiagnostics": path.resolve(
          import.meta.dirname,
          "src/embed/diagnostics.ts",
        ),
      },
    },
    define: {
      "import.meta.env.VITE_BODYSENSE_REFERENCE_MUSCLES_URL": JSON.stringify(
        "./assets/anatomy/z-anatomy-muscles-v1.glb",
      ),
      "import.meta.env.VITE_BODYSENSE_ANATOMY_CATALOG_URL": JSON.stringify(
        "./assets/anatomy/vanatome/releases/1.4.0/catalog.json",
      ),
    },
    build: {
      ...config.build,
      outDir: "../../ui",
      emptyOutDir: true,
      rolldownOptions: {
        ...config.build?.rolldownOptions,
        input: path.resolve(import.meta.dirname, "embed/index.html"),
      },
    },
  };
});
