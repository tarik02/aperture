import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { defineConfig } from "vite-plus";

// As the checks of real sessions have it, and for their reasons: one of these files starts a
// node with sessions, and a browser that watches the console.
const told = Number(process.env["APERTURE_E2E_WORKERS"]);
const workers = Number.isInteger(told) && told > 0 ? told : 2;

const SKILLS = new URL("../../skills/", import.meta.url).pathname;
const SKILL = "skill:";

/**
 * `skill:<name>` is the skill of that name as `skills/` has it: each file's path in its
 * directory, and its text. What the control plane serves of a skill is so built into it
 * from the one place it is written, and no copy of it is kept to fall behind.
 */
const skills = {
  name: "aperture-skills",
  resolveId: (id: string) => (id.startsWith(SKILL) ? `\0${id}` : null),
  load: (id: string) => {
    if (!id.startsWith(`\0${SKILL}`)) {
      return null;
    }
    const root = join(SKILLS, id.slice(`\0${SKILL}`.length));
    const files = readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .map((path) => [relative(root, path), readFileSync(path, "utf8")]);
    return `export default ${JSON.stringify(Object.fromEntries(files))};`;
  },
};

export default defineConfig({
  plugins: [skills],
  // The program as node runs it: one file with this workspace's own packages in it, whose
  // sources node does not run as they are. What comes from the registry stays beside it.
  pack: {
    entry: { main: "src/main.ts" },
    platform: "node",
    format: "esm",
    deps: { alwaysBundle: [/^@aperture-browser\//u], onlyBundle: false },
    dts: false,
    sourcemap: true,
    plugins: [skills],
  },
  test: {
    include: ["tests/**/*.test.ts"],
    globalSetup: ["../../e2e/src/failures-setup.ts"],
    setupFiles: ["../../e2e/src/worker-setup.ts"],
    // Each file starts a database of its own, and one of them a node with a session.
    testTimeout: 120_000,
    hookTimeout: 120_000,
    maxWorkers: workers,
  },
});
