# Secrets in what tools return

What a session's browser tools return goes into an agent's transcript, and from there to logs, model providers and whoever reads them. A page often shows secrets: a settings page has an API token in a read-only field, an app logs its bearer token to the console, `localStorage` holds a JWT. Aperture masks those secrets in what the tools return, and saves one to a session file when the task needs it. This page says how, and what is still open.

It started with a compact `snapshot` of a chat app's settings page, which printed `textbox "Workspace token field" [readonly value="xoxp-…"]` in full. The token reached the transcript and had to be revoked.

## Where values leave the browser

Every tool call, over the session's `/mcp` and through the control plane's MCP and `sessions.call`, which pass calls on to it, ends in one place in the runner: `Automation::call`. Masking is done there, once, for every tool.

| Path | What it returned before | Now |
|---|---|---|
| `snapshot`, compact | Names and text of elements; a read-only text field's value (up to 80 characters) unless it is a password or its `autocomplete` names a password, one-time code or card; a select's chosen option. Editable fields' values are never shown. | Read-only values labelled or shaped as secrets are masked; known tokens anywhere in the text are masked; `reveal` |
| `snapshot`, `mode: aria` | Playwright's AI snapshot: editable values left out, text as it is | Known tokens masked; `reveal` |
| `eval` | Whatever the script returns, "as-is, without secret redaction" | Known tokens masked, and values assigned to secret names (`api_key = …`); `reveal` |
| `execute` | What the script returns; the tools it calls inside give it their results unmasked | Its result is masked; `reveal` |
| `network` | Already masked by `browse`: authorization, API-key and CSRF headers, every cookie value, secret-named query, fragment, JSON and form fields, token-like path segments, and those values where they appear again. HTML, scripts and other bodies are never fetched. | Known tokens masked as well. What `browse` masked is gone, and `download` cannot save it |
| `console` | The page's messages as they are | Known tokens masked, and values assigned to secret names; `reveal` |
| `webmcp` | What the page's own tools return | Known tokens masked; `reveal` |
| `navigate`, `click`, `tabs`, `wait_for`, `dialog` and the rest | URLs, titles, dialog messages, error text | Known tokens masked. A secret in a URL query under a plain name (`?code=…`) is not |
| `screenshot`, `screenshot_diff`, `recording` | Pixels | Not masked |
| `files` | Names and sizes; no bytes | Unchanged. `sessions.file_link` hands out the bytes themselves |

Outside the tools, the DevTools endpoint (`/cdp`), the workbench's DevTools, storage state and the picture people watch carry everything as it is. They are for whoever runs the session, not for a model, and stay as they are. Events never hold a secret.

## What counts as a secret

| Signal | Catches | Misses (false negatives) | Wrong (false positives) |
|---|---|---|---|
| **Token shapes** (gitleaks' rules): Slack, GitHub, GitLab, OpenAI, Anthropic, Stripe, AWS, Google, npm, Hugging Face and some 100 more kinds, JWTs, PEM private keys | Most API tokens people copy around, wherever they show up: text, JSON, console, URLs | Tokens with no fixed shape (most session ids, AWS secret keys, many internal services), passwords | Example tokens in documentation, which have the real shape |
| **Credential schemes**: `Bearer …` with a digit in it, `Basic …` that decodes to `user:password` | Authorization values echoed in text, logs or curl snippets | A credential without its scheme | Few, after the two checks: "Basic authentication" and `Bearer YOUR_TOKEN` are let be |
| **Input semantics**: `type=password`, `autocomplete` password/one-time-code/card, read-only field labelled token/secret/key/password/credential, read-only value shaped as a token | The incident's field, whatever the token's kind | A secret in a field with a plain label and a short value; secrets that are text, not a field | A read-only field labelled "Primary key" (labels match whole words, so "Keyboard" is not one); a long order id in a read-only field |
| **Header and field names**: `authorization`, `cookie`, `set-cookie`, `x-api-key`, `*token*`, `*secret*`, `password`… | Network exchanges, where names are reliable | Secrets under neutral names | In arbitrary JSON from `eval`, names such as `sessionCount` or `authorName` would mask ordinary data |
| **Assigned names** (gitleaks' rules by name): a value after `api_key =`, `"token":`, `SNYK_TOKEN=` and the like, with a digit and the rule's entropy floor | `.env`-like text and configuration objects that `eval` and `console` return | A secret under a plain name, or one with no digit | In page scripts: site keys, content hashes and UUIDs a page assigns to `key` or `token` names |
| **High entropy** | Anything random-looking | Low-entropy passwords | Hashes, ids, cache keys, base64 images, build hashes: many on any page |

So: token shapes and schemes everywhere, input semantics in the snapshot, assigned names in what `eval` and `console` return, and names in network exchanges, as `browse` already does. Entropy alone is used only together with a field's semantics (a read-only field's value shaped as a token: 24 characters or more, mixed classes, not a UUID or a word slug, the test `browse` uses for URL path segments), and as the floor some gitleaks rules set.

### The rule set

Token shapes come from a maintained rule set instead of a list of our own. The candidates, measured on about 400 KB of visible text and 5 MB of HTML from 17 public pages (encyclopaedia articles, news, API docs about tokens, repository pages), with Rust's `regex`:

| | License | Upkeep | Rules usable | Finds on page text | Time per 50 KB of text |
|---|---|---|---|---|---|
| **gitleaks**, default config, rules by shape | MIT | Active; one generated TOML | 118 of 222 (the rest find a value by the name it is assigned to) | 2, both example credentials in docs | about 1.5 ms (4.5 ms with our schemes and wider token ends) |
| gitleaks, all rules, as they are | MIT | | 219 (3 exceed `regex`'s default size limit) | the same 2 | about 18 ms, 76 ms on HTML |
| gitleaks, all rules, as loaded here | MIT | | 222 | the same 2 in text; 13 in the pages' scripts | about 6 ms on HTML |
| Titus (Nosey Parker's successor) | Apache-2.0 | Active; YAML per provider, with examples | 486 of 544 (lookarounds and flags `regex` lacks) | 5: hex digests, placeholders | about 34 ms |
| Nosey Parker | Apache-2.0 | Archived | | | |
| secrets-patterns-db | CC BY-SA 4.0 | Last change 2025; quality varies by pattern | | | |
| trufflehog | AGPL-3.0 | Active, Go detectors in code | not embeddable | | |

No Rust crate carries a maintained rule set: what crates.io has are scanners with rules of their own, or names held for nothing.

gitleaks is taken: its rules by shape find nothing else in ordinary page text, run fastest, cover the same kinds as the others' common ones, and its license asks for its notice alone. Its rules that find a secret by the name it is assigned to (`api_key = …`) look only at what `eval` and `console` return, where `.env`-like text and configuration objects turn up: in page text they found nothing more, and in a page's scripts they find what is assigned to `key` names, which is often a site key or a hash. Titus' examples and negative examples would make good tests, and its rules are the second choice should gitleaks stop being kept.

The file is [`gitleaks.toml`](../crates/runner/src/automation/gitleaks.toml), vendored as gitleaks generates it, with the commit it is of and gitleaks' license at its top. To update it, fetch `config/gitleaks.toml` of a newer commit and put the same header on it. If `regex` cannot compile a rule, the runner logs the failure at debug level on first use and skips that rule. With the 64 MB size limit all current patterns compile. What is done to the rules as they load:

- **Token ends.** Many rules ask that a token end in a quote, a space or `;`, as in code. Page text ends one with a full stop or a bracket as often, so the end is any character a token does not have.
- **Rules by name** lose what they allow before the name (`[\w.-]{0,50}?`), which is never masked: starting with it, a pattern is scanned some 30 times as slowly. A value they find is a secret only with a digit in it, as a name such as `key` is given words and labels too, in any language.
- **What a rule takes from gitleaks**: its keywords, one of which a text has to have for the rule to look at it; its secret group, so only the secret is masked; its entropy floor; its allowlists and the global one, by regex and stop word. Allowlists of file paths never hold, as a result has no path.

## How a masked value looks

```
«redacted slack-user-token xoxp-…(79) sha:1a2b3c4d»
«redacted field (32) sha:9f00e1c2»
Bearer «redacted bearer (40) sha:77ab01de»
```

The rule that found it (`field` for the snapshot's read-only fields), the keyword it starts with where the rule has one, the length, and the first 8 hex digits of the value's HMAC-SHA256 with a random key the runner makes when it starts. `download` answers with the same digest, so a saved file is matched to its mask. The same value has the same digest wherever it shows up in the session, so an agent can tell that the token in a field is the one the console logged, or that a value changed after rotation, without seeing it. The key keeps a short password's digest from being looked up in a table. It changes when the runner restarts, as on suspend and resume, so digests are not compared across that. A value a result has escaped, as JSON escapes a key's line breaks, is digested as it is unescaped.

`«»` keep a masked value one token wide in JSON and in snapshot lines, and nobody types them by accident.

## Getting a value the task needs

- **`download` with `sha`** saves a value a result showed masked to `downloads/<name>`, as it was, and answers with only its `path`, `size` and `sha`, the digest its mask shows. The caller fetches the file as any download (`sessions.file_link`, or `GET /files/downloads/<name>`). The runner keeps the last 256 values it masked, in memory, by their digest, for this alone: no other tool reads them, they are gone when the runner stops, and a digest two of them share saves neither.
- **`download` with a tab** and a field's `ref`/`selector` or an `expression` saves a value without a result showing it first, and **`fill`'s `value_file`** and **`eval`'s `arg_file`** put a file's value into a page.
- **`reveal: true`** on `snapshot`, `eval`, `execute`, `console` and `webmcp` returns the result unmasked, for a value the task has to read there and then. It puts the value in the transcript, so `download` by `sha` comes first; the tools' descriptions say so. Values that moved through files stay `[secret <path>]` in a result revealed too.

These are one way to write secret files, whichever way a value comes: `download` writes them all, and a value it saved shows as `[secret <path>]` in the results that follow, before masking would show it as `«redacted …»`.

Masking is on for every session, with no setting to turn it off.

## Where it lives

In the runner: [`redaction.rs`](../crates/runner/src/automation/redaction.rs) masks every tool's text in `Automation::call`, after [`secrets.rs`](../crates/runner/src/automation/secrets.rs) has put `[secret <path>]` in place of the values that moved through files. Pictures are left alone. MCP over the session's own route, the control plane's MCP and `sessions.call` all end there, so they agree. The tool specs say what is masked, and the control plane's copy of them (`apps/control/src/mcp/gen/session-tools.json`) is generated from the runner. A background thread parses the rules at startup. The runner compiles each pattern the first time a result passes its tool and keyword filters, before scanning that result. It keeps the compiled pattern for the rest of the session.

It reuses what `browse` has (`browse_capture::redaction`: the token-segment test and network masking) instead of a second copy. The read-only rule works on the snapshot's text after `browse` makes it; doing it inside `browse`'s capture script would be cleaner and is worth offering upstream.

## Prior art

- **Playwright MCP**: `--secrets` takes a dotenv file; those values are replaced by their names in what the tools return, and the model fills them in by name. Exact values, no detection.
- **browser-use**: `sensitive_data` maps placeholders to values per domain; the model sees and writes `<secret>name</secret>` and the value is put in only when typing. Same idea: secrets the user names.
- **gitleaks**: a rule is a regex with keywords that must appear first, an entropy floor and allowlists. Used as it is, above.
- **Titus / Nosey Parker**: rules per provider with examples that must match and examples that must not. The second choice, above.
- **trufflehog**: detectors per provider and an optional check of each found key against its API. Checking is out of place in a tool result.
- **`browse`'s network capture**: names of headers and fields, values remembered and masked where they reappear. Already in use.

## Open questions

Left out for now, each a change of its own:

1. **Known values.** A session-level list of values to mask exactly, from the user, which catches secrets of no shape. `secrets.rs` keeps one already for values that moved through files; the user's would join it.
2. **URLs.** Masking secret-named query and fragment fields (`?code=`, `#access_token=`) in every URL tools return, as `network` does. OAuth callbacks put real secrets there; the cost is masking harmless `?code=` parameters.
3. **Key names in `eval` results.** Masking JSON fields by their key alone, as `network` does, beyond the names gitleaks' rules know. Catches `{"refresh_token": "…"}` from storage, but would mask a lot of ordinary data.
4. **Pictures.** Screenshots and recordings show what the snapshot masks. Blurring password and secret-labelled fields before a capture would cover the common case; text in images is not found otherwise.
5. **Inside `execute`.** The tools a script calls give it unmasked results, and only what the script returns is masked. A script that reshapes a token (splits or encodes it) gets it past the mask.
6. **Upstream.** Whether to move the read-only rule into `browse`'s capture script, so `browse` and Aperture mask the same way.
