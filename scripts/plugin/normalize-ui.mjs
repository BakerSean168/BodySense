import { readFile, writeFile, rm } from "node:fs/promises";
// Vite emits paths relative to embed/index.html; preserve them after flattening.
const html = await readFile("ui/embed/index.html", "utf8");
await writeFile("ui/index.html", html.replaceAll("../assets/", "./assets/"));
await rm("ui/embed", { recursive: true });
