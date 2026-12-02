import { rename } from "node:fs/promises";
await rename("ui/embed/index.html", "ui/index.html");
