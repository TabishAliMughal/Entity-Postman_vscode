# Entity API Client

An API client for VS Code. Requests are plain JSON files in `.entity/postman/` inside your project, so git shares them. Every request shows its curl command (redacted by default). No account, no telemetry. Not affiliated with Postman, Inc. Imports Postman, OpenAPI, Insomnia, HAR, `.http`, WSDL, Bruno, Thunder Client and Hoppscotch.

## Features

- **Tree and editor**: `{{` variable completion and hover, history view, typed new-request form from an OpenAPI catalog, nested folders, create/rename/duplicate/delete (trash), broken or merge-conflicted files are shown and never rewritten. Request editor with params, headers (duplicates and truly empty headers kept), bodies (JSON, text, XML, HTML, form, multipart and binary files, GraphQL), auth, assertions, extraction, project/folder/request scripts, settings and Markdown docs.
- **Movable cards**: drag the Response header to any edge, use the layout menu or `Entity API: Move Response Card Left/Right/Top/Bottom`; keyboard splitter; personal preference kept in VS Code, not in the project; stacks below 700 px.
- **curl**: live curl for bash, cmd, PowerShell 7 and Windows PowerShell 5.1, redacted by default; import a curl command.
- **Variables and environments**: scopes runtime > environment > folder, dynamic variables, `{{$base64 x}}`/`$sha256`/`$hmacSha256`/`$urlEncode`, secrets in SecretStorage bound to hosts, `.env.local.json` overrides, `.env` and prompt variables, status bar switcher, base URL override.
- **Auth**: bearer, basic, API key, header pair, OAuth 2.0 (client credentials, password, authorization code with PKCE, implicit, device code, refresh), JWT (HS/RS/ES/PS), Digest, AWS SigV4, OAuth 1.0a, Hawk, WSSE, NTLM, Akamai EdgeGrid, ASAP, netrc.
- **TLS and network**: client certificates (PEM/PFX, mTLS), throwaway certificate, custom CA, TLS version and ciphers, proxy (from `http.proxy` or per environment, with bypass list and credentials), Unix sockets and Windows named pipes, redirects options, cookie jar and manager, timeline (connect/TLS/first byte, remote IP, certificate).
- **Testing**: no-code assertions (status, regex, JSONPath, header, time, size, correlation echo), extraction, skip rules, sandboxed `pm.*` scripts (QuickJS WebAssembly), runner with iterations, data files, delay, stop on failure, JUnit/JSON/HTML reports, VS Code Test Explorer, snapshot tests, load test with k6 export, CLI (`dist/cli.js`, `entity-api run <folder>`).
- **Protocols**: GraphQL (introspection, completion), WebSocket, Server-Sent Events, gRPC (unary, streaming, reflection), gRPC-Web helpers, Socket.IO, MQTT, SOAP/WSDL, MCP (stdio and HTTP), tRPC batch URLs.
- **Servers**: local mock from saved examples, webhook listener (both 127.0.0.1, started on demand).
- **Code generation** for ten languages and shell-script export; documentation export (HTML/Markdown); OpenAPI sync that keeps your edits.

Docs: [usage](docs/usage.md), [storage format](docs/storage-format.md), [security notes](docs/security.md), [migration from Postman and Thunder Client](docs/migration.md), [supported `pm.*` calls](docs/pm-supported.md) and [what is and is not built](docs/implementation-status.md).

## Install

Marketplace: search "Entity API Client" (`TabishAliMughal.entity-api-client`), or `code --install-extension entity-api-client-<version>.vsix`.

## Develop

```
npm install
npm test                 # Vitest unit tests (core has no vscode import)
npm run build            # typecheck + esbuild (extension, CLI, lazy protocol bundles)
npm run test:integration # @vscode/test-electron tests (set EAPI_TEST_CACHE to a folder with room for VS Code)
npm run package          # .vsix via vsce
```

Webview layout and accessibility pages: `node test/webview/build.js <dir>`.
