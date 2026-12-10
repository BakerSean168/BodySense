import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  readFile,
  readdir,
  lstat,
  writeFile,
  mkdtemp,
  rm,
} from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import os from "node:os";
import { loadManifest, stageCanvasAtlas } from "../anatomy/atlas-release.mjs";

const manifest = JSON.parse(await readFile("manifest.json", "utf8"));
const tag = process.argv[2];
if (tag !== manifest.version)
  throw new Error("Exact Release tag must equal manifest.version");
const output = path.resolve("dist/plugin");
await mkdir(output, { recursive: true });
const staging = await mkdtemp(path.join(os.tmpdir(), "bodysense-package-"));
try {
  for (const entry of ["manifest.json", "ui", "context", "mcp"]) {
    await cp(entry, path.join(staging, entry), {
      recursive: true,
      dereference: false,
    });
  }
  await cp("plugin/README.md", path.join(staging, "README.md"));
  // The anatomy atlas ships inside the package; its CC BY-SA attribution is
  // part of the asset and must never be split from it.
  for (const name of [
    "z-anatomy-muscles-v1.glb",
    "z-anatomy-muscles-v1.ATTRIBUTION.txt",
  ]) {
    const dir = path.join(staging, "assets", "anatomy");
    await mkdir(dir, { recursive: true });
    await cp(path.join("apps/web/public/anatomy", name), path.join(dir, name));
  }
  const atlasRoot = path.join(staging, "ui", "assets", "anatomy");
  await mkdir(atlasRoot, { recursive: true });
  await cp(
    "apps/web/public/anatomy/z-anatomy-muscles-v1.glb",
    path.join(atlasRoot, "z-anatomy-muscles-v1.glb"),
  );
  await cp(
    "apps/web/public/anatomy/z-anatomy-muscles-v1.ATTRIBUTION.txt",
    path.join(atlasRoot, "z-anatomy-muscles-v1.ATTRIBUTION.txt"),
  );
  const { manifest: atlasManifest } = await loadManifest("1.4.0");
  const atlasCache = path.resolve(
    process.env.BODYSENSE_CANVAS_ATLAS_CACHE ??
      "dist/plugin/canvas-atlas-1.4.0",
  );
  await stageCanvasAtlas({ manifest: atlasManifest, outputRoot: atlasCache });
  await cp(atlasCache, path.join(atlasRoot, "vanatome"), { recursive: true });
  for (const platform of ["linux", "darwin", "windows"]) {
    for (const arch of ["amd64", "arm64"]) {
      const dir = path.join(staging, "bin", `${platform}-${arch}`);
      await mkdir(dir, { recursive: true });
      execFileSync(
        "go",
        [
          "build",
          "-trimpath",
          `-ldflags=-s -w -X main.version=${manifest.version}`,
          "-o",
          path.join(
            dir,
            `bodysense-kernel${platform === "windows" ? ".exe" : ""}`,
          ),
          "./cmd/bodysense-kernel",
        ],
        {
          cwd: "apps/api",
          env: {
            ...process.env,
            CGO_ENABLED: "0",
            GOOS: platform,
            GOARCH: arch,
          },
          stdio: "inherit",
        },
      );
    }
  }
  const checksums = {};
  async function walk(dir) {
    for (const name of (await readdir(dir)).sort()) {
      const file = path.join(dir, name);
      const stat = await lstat(file);
      if (stat.isSymbolicLink())
        throw new Error("Package may not contain symlinks");
      if (stat.isDirectory()) {
        await walk(file);
        continue;
      }
      if (!stat.isFile())
        throw new Error("Package may only contain regular files");
      const bytes = await readFile(file);
      checksums[path.relative(staging, file).split(path.sep).join("/")] = {
        sha256: createHash("sha256").update(bytes).digest("hex"),
        size: bytes.length,
      };
    }
  }
  await walk(staging);
  for (const required of manifest.artifacts)
    if (!checksums[required]) throw new Error(`Missing artifact: ${required}`);
  // Record every binary and static asset, not just index.html.
  const packagedManifest = {
    ...manifest,
    artifacts: Object.keys(checksums).filter(
      (name) => name !== "manifest.json",
    ),
  };
  await writeFile(
    path.join(staging, "manifest.json"),
    JSON.stringify(packagedManifest, null, 2) + "\n",
  );
  const bytes = await readFile(path.join(staging, "manifest.json"));
  checksums["manifest.json"] = {
    sha256: createHash("sha256").update(bytes).digest("hex"),
    size: bytes.length,
  };
  await writeFile(
    path.join(staging, "checksums.json"),
    JSON.stringify(checksums, null, 2) + "\n",
  );
  for (const [file, expected] of Object.entries(checksums)) {
    const data = await readFile(path.join(staging, file));
    if (
      data.length !== expected.size ||
      createHash("sha256").update(data).digest("hex") !== expected.sha256
    )
      throw new Error(`Digest mismatch: ${file}`);
  }
  const archive = path.join(output, `${manifest.id}-${tag}.tar.gz`);
  execFileSync("tar", ["-czf", archive, "-C", staging, "."], {
    stdio: "inherit",
  });
  console.log(archive);
} finally {
  await rm(staging, { recursive: true, force: true });
}
