# Entity-Postman_vscode

An API client for VS Code (working name Entity Postman; the published name is an open decision, see the PRD). It sends HTTP requests, saves them per project, and shows the equivalent curl command for every request. Free, no account, no telemetry.

Status: In development (planning complete). There is no code yet; the documents below define what will be built. They live in the Entity root repo (TabishAliMughal/Entity) at `Extensions/Entity-Postman_vscode/docs/`.

## Idea

- Requests, folders and environments are plain files in `.entity/postman/` under the opened workspace folder, so any project carries its own and git shares them.
- A side panel lists direct requests and categories containing groups containing requests.
- Environments are created once and reused by any request. Secrets live in VS Code SecretStorage, bound to hosts, never in files.
- Every request shows a correct curl command (bash, cmd, PowerShell) with secrets redacted by default.
- Includes everything the author's existing browser console does (mTLS, scenarios, runner, auth negative testing) plus Postman import and the rest of the Postman feature set that does not need a server or account. It is built and released as one piece.

## Planned stack

TypeScript, esbuild, Vitest, VS Code extension API. Pure JS and WASM only (no native modules).

## Documents

| File | Content |
|---|---|
| [docs/PRD.md](docs/PRD.md) | Problem, goals, requirements (FR-xxx), risks, open decisions |
| [docs/feature-matrix.md](docs/feature-matrix.md) | Every researched feature and every parity item mapped to a requirement or an exclusion |
| [docs/ux-spec.md](docs/ux-spec.md) | Wireframes, keyboard, accessibility, empty and error states |
| [docs/storage-format.md](docs/storage-format.md) | Folder layout and JSON formats |
| [docs/architecture.md](docs/architecture.md) | Modules, send pipeline, curl generator, security, libraries, spikes |
| [docs/testing.md](docs/testing.md) | Test strategy, curl round-trip fuzz |
| [docs/Roadmap.md](docs/Roadmap.md) | One ordered build plan and the release gate |

## Setup

Prerequisites: Node.js and VS Code. Install with `npm ci`, build with `npm run build`, test with `npm test` (scripts land with the first code).

## Licence

All rights reserved.
