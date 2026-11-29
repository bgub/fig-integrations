import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

import { pack, root } from "./pack.mjs";

const packed = pack();
for (const { path, manifest } of packed) {
  const metadata = JSON.parse(
    execFileSync("tar", ["-xOf", path, "package/package.json"], { encoding: "utf8" }),
  );
  assert.equal(metadata.version, manifest.version);
  assert.equal(metadata.private, undefined);
  assert.ok(!JSON.stringify(metadata).includes("catalog:"));
  assert.ok(!JSON.stringify(metadata).includes("workspace:"));
  const files = execFileSync("tar", ["-tf", path], { encoding: "utf8" })
    .split("\n")
    .filter(Boolean);
  assert.ok(files.includes("package/LICENSE"));
  for (const entry of Object.values(metadata.exports)) {
    for (const target of Object.values(entry)) {
      assert.ok(
        files.includes(`package/${target.replace(/^\.\//, "")}`),
        `Missing export ${target}`,
      );
    }
  }
  for (const file of files.filter((file) => file.endsWith(".d.ts"))) {
    const declaration = execFileSync("tar", ["-xOf", path, file], { encoding: "utf8" });
    assert.ok(
      !/\.pnpm\/|\/Users\/|\.\.\/src\//.test(declaration),
      `Non-portable declaration ${file}`,
    );
  }
}

for (const [auth, convex] of [["1.7.18", "1.49.0"]]) {
  const directory = mkdtempSync(resolve(tmpdir(), "fig-integrations-package-"));
  try {
    writeFileSync(
      resolve(directory, "package.json"),
      JSON.stringify({
        private: true,
        type: "module",
        dependencies: {
          ...Object.fromEntries(
            packed.map(({ path, manifest }) => [manifest.name, `file:${path}`]),
          ),
          "@bgub/fig": "2.0.0",
          "@bgub/fig-dom": "2.0.0",
          "@bgub/fig-server": "2.0.0",
          "@convex-dev/better-auth": "0.13.0",
          "better-auth": auth,
          "@better-auth/oauth-provider": auth,
          "@modelcontextprotocol/server": "2.3.0",
          "convex-test": "0.0.75",
          zod: "^4.0.0",
          convex,
        },
      }),
    );
    execFileSync("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund"], {
      cwd: directory,
      stdio: "pipe",
      encoding: "utf8",
    });
    const entries = packed.flatMap(({ manifest }) =>
      Object.entries(manifest.exports)
        .filter(([, target]) => target.import || target.default)
        .map(([entry]) => manifest.name + entry.slice(1)),
    );
    const smoke = `for (const entry of ${JSON.stringify(entries)}) await import(entry);`;
    for (const conditions of [[], ["--conditions=fig-development"]]) {
      execFileSync(process.execPath, [...conditions, "--input-type=module", "-e", smoke], {
        cwd: directory,
        stdio: "pipe",
        encoding: "utf8",
      });
    }
    writeFileSync(
      resolve(directory, "consumer.ts"),
      readFileSync(resolve(root, "test/consumer.ts")),
    );
    writeFileSync(
      resolve(directory, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          skipLibCheck: true,
          noEmit: true,
          target: "ES2022",
          module: "ESNext",
          moduleResolution: "bundler",
          lib: ["ES2024", "DOM"],
          types: [],
        },
        files: ["consumer.ts"],
      }),
    );
    execFileSync(
      resolve(root, "node_modules/.bin/tsc"),
      ["--noEmit", "-p", resolve(directory, "tsconfig.json")],
      { cwd: directory, stdio: "pipe", encoding: "utf8" },
    );
    console.log(`Packed imports and declarations passed: Better Auth ${auth}, Convex ${convex}`);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
