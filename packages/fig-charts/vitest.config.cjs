const conditions = process.env.NODE_OPTIONS?.includes("fig-development") ? ["fig-development"] : [];
module.exports = {
  resolve: { conditions },
  ssr: { resolve: { conditions, externalConditions: conditions } },
  test: {
    environment: "happy-dom",
    include: ["test/*.test.ts"],
    server: { deps: { inline: [/@bgub\/fig/] } },
  },
};
