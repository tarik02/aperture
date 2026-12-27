# Effect 4.2.0: MCP Events

`effect@4.2.0.patch` ports the SEP-3415 implementation from
[slack-mcp at e74f20d](https://github.com/tarik02-org/slack-mcp/blob/e74f20d943a73f28459e3612b4abb065ae37e210/patches/effect%404.2.1.patch),
itself based on `pingdotgg/t3code`'s `patches/effect@4.2.0.patch`.
It excludes Slack's SQL, stateful session ownership and legacy SSE changes.

Aperture uses the extension and standard MCP routing headers, not legacy client
bridges. Of webhooks it takes only that `events/list` offers them. The patch keeps
subscriptions in the process; Aperture keeps them in its database and answers
`events/subscribe` and `events/unsubscribe` before the MCP server, in
`apps/control/src/subscriptions`. What `mcpWebhooks` has here over the original
(`authorize`, the sanitized `terminated`) is not used, and need not be carried over
to another version of the patch.

## Updating

Use `nix develop` and the workspace pnpm. `pnpm patch effect@4.2.0` gives an
editable copy, including the current patch. Edit that copy, not `node_modules`.
Effect distributes both TypeScript sources and executable `dist` files; the
patch must update both. Match the package's `.js` import paths, and mirror any
public signature change in `dist/ai/McpServer.d.ts`. For the webhook module,
from the workspace root with `EDIT` pointing at the editable copy:

```sh
export EDIT
node --input-type=module <<'JS'
import fs from 'node:fs'
import ts from 'typescript'
const base = process.env.EDIT
const src = fs.readFileSync(`${base}/src/ai/internal/mcpWebhooks.ts`, 'utf8')
const { outputText } = ts.transpileModule(src, { compilerOptions: {
  target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext,
  rewriteRelativeImportExtensions: true
}})
fs.writeFileSync(`${base}/dist/ai/internal/mcpWebhooks.js`, outputText.replace(/[ \t]+$/gm, ''))
JS
pnpm patch-commit "$EDIT"
pnpm install --frozen-lockfile
pnpm --dir apps/control typecheck
pnpm --dir apps/control build
```

Keep `patches` in both Nix source sets. The lockfile records the patch hash;
`workspacePnpmDeps` hashes fetched packages, not edits to their sources.
Remove this patch and its `patchedDependencies` entry when the installed Effect
release supports SEP-3415.
