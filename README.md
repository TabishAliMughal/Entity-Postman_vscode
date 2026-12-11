# Entity API Client

An API client for VS Code. Requests are plain JSON files in `.entity/postman/` inside your project, so git shares them. Every request shows its curl command (redacted by default). No account, no telemetry.

## Features

- Side panel tree: requests, folders (nested), create, rename, duplicate, delete (to trash), Reopen as Text, broken or merge-conflicted files are shown with a warning and never rewritten.
- Request editor: method, URL, params, headers (duplicates and truly empty headers kept), body modes (JSON, text, XML, HTML, form, GraphQL), auth (bearer, basic, API key, header pair, inherited from folders), assertions.
- Response card: status, time, size, body, headers, raw request, checks. Move it left, right, top or bottom by dragging its header to an edge, the layout menu, or the commands `Entity API: Move Response Card ...`. Resize with the splitter (arrow keys, double-click to reset). The choice is a personal preference stored in VS Code, not in the project.
- curl strip for bash, cmd, PowerShell 7 and Windows PowerShell 5.1; copy redacted or runnable; paste a curl command via "Import curl Command".
- Environments (`.entity/postman/environments/*.env.json`, local overrides in `*.env.local.json`), status bar switcher, secret variables kept in VS Code SecretStorage (`Entity API: Set Secret Variable`), runtime variables from response extraction.
- Variables `{{name}}` with scopes runtime > environment > folder, dynamic variables (`$guid`, `$timestamp`, `$randomInt`, ...), `{{$base64 x}}`, `{{$sha256 x}}`, `{{$hmacSha256 key x}}`, `{{$urlEncode x}}`.
- Runner for a folder or the whole project with PASS/FAIL/SKIP and reasons, JUnit report.
- Import Postman collection v2.1 and environments; export Postman 2.1.
- Last 500 sends kept privately (extension storage).

See `docs/usage.md`. Planned items not yet built are listed in `docs/implementation-status.md`.

## Install

Marketplace: search "Entity API Client" (`TabishAliMughal.entity-api-client`), or `code --install-extension entity-api-client-<version>.vsix`.

## Develop

```
npm install
npm test                 # Vitest unit tests (core has no vscode import)
npm run build            # typecheck + esbuild
npm run test:integration # @vscode/test-electron smoke tests
npm run package          # .vsix via vsce
```

Docs for the design live in the Entity root repo at `Extensions/Entity-Postman_vscode/docs/`.
