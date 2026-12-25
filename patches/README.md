# Effect 4.2.0: MCP Events

`effect@4.2.0.patch` ports the SEP-3415 implementation from
[slack-mcp at e74f20d](https://github.com/tarik02-org/slack-mcp/blob/e74f20d943a73f28459e3612b4abb065ae37e210/patches/effect%404.2.1.patch),
itself based on `pingdotgg/t3code`'s `patches/effect@4.2.0.patch`.
It excludes Slack's SQL, stateful session ownership and legacy SSE changes.

Aperture uses the extension and standard MCP routing headers, not legacy client
bridges. Poll, stream and webhook payloads all keep the producer's `eventId`.
Each webhook message has a separate random `webhook-id`, reused across retries.
`EventWebhooksOptions.authorize` checks event access before the endpoint
challenge and on every event or gap delivery attempt. Renewal replaces this
check with one bound to the new request. An explicit denial stops delivery;
a defect during authorization skips the POST and uses the same bounded backoff
as transport failures. Exhausting the authorization retry budget fails with
`InternalError` without advancing the cursor.

Only the final `terminated` notification bypasses event authorization, including
after access is revoked. It contains a fixed, sanitized error with no event,
source error details, cursor or session data. The verified endpoint, URL guard
and signing rules still apply. Unexpected EOF and stream defects also trigger
this terminal notification. Only `Forbidden`, `Unsupported` and `NotFound` retain
their codes; other errors are mapped to `InternalError`. Authorization defects
log a warning with the attempt number and stream defects log an error. Neither
log includes the defect, callback URL or event payload.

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
release supports SEP-3415 with equivalent identity, delivery authorization and
callback safety guarantees, or after those hooks have been moved to the caller.
