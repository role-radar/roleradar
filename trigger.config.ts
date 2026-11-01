import { defineConfig } from "@trigger.dev/sdk";

export default defineConfig({
  project: process.env.TRIGGER_PROJECT_REF ?? "proj_REPLACE_ME", // from the trigger.dev dashboard after `npx trigger.dev login`
  dirs: ["./src/trigger"],
  runtime: "node",
  maxDuration: 600,
  retries: {
    enabledInDev: false,
    default: { maxAttempts: 2, minTimeoutInMs: 5_000, maxTimeoutInMs: 30_000, factor: 2, randomize: true },
  },
});
