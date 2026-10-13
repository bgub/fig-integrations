import { runCli } from "tegami/cli";
import { tegami } from "tegami";
import { github } from "tegami/plugins/github";

await runCli(
  tegami({
    ignore: ["fig-integrations"],
    npm: {
      client: "pnpm",
      onBreakPeerDep: "set",
      updateLockFile: true,
      trustedPublish: { provider: "github", workflow: "publish.yml" },
    },
    plugins: [github({ repo: "bgub/fig-integrations", versionPr: { base: "main" } })],
  }),
);
