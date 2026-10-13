import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../", import.meta.url));
export const packages = readdirSync(resolve(root, "packages")).map((directory) => {
  const location = resolve(root, "packages", directory);
  return { location, manifest: JSON.parse(readFileSync(resolve(location, "package.json"))) };
});

export function pack() {
  const destination = resolve(root, "artifacts", "packages");
  mkdirSync(destination, { recursive: true });
  return packages.map(({ location, manifest }) => {
    execFileSync("pnpm", ["pack", "--pack-destination", destination], {
      cwd: location,
      stdio: "pipe",
    });
    const path = resolve(
      destination,
      `${manifest.name.replace(/^@/, "").replace("/", "-")}-${manifest.version}.tgz`,
    );
    return { path, manifest };
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const { path } of pack()) console.log(path);
}
