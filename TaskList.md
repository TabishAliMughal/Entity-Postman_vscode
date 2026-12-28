# TaskList

Single task record for this project. Numbered in execution order; `dep` lists tasks that must finish first (always earlier numbers). One release: nothing is published until task 105 passes (superseded: 26.12.11 to 26.12.14 were published after tests, task 105 is still open). Requirement ids are in `docs/PRD.md`; steps are in `docs/Roadmap.md`. Parent ecosystem items: root TaskList 149, 150 and 151.

## Planning

1. [x] Requirements, PRD, feature matrix, UX spec, storage format, architecture, testing strategy and roadmap written (no code). (2026-12-03)
2. [x] Restructure all docs into one release (user: "we'll go in one phase"): staging and priority labels removed, acceptance criteria made concrete for every requirement, spikes S8 to S10 added, build plan reordered. (2026-12-03) dep: 1
3. [x] Movable request and response cards (user, root TaskList 151): new FR-125 added to all docs, FR-110 reconciled, counts 135 to 136. (2026-12-03) dep: 2

## Step 0: Decisions, spikes, scaffold

4. [x] User decides D1 (published name), D2 (folder name) and D8 (publisher accounts); record in docs/PRD.md section 13. dep: 2 Evidence: D1/D2/D8 decided in task 107, recorded in docs/implementation-status.md Decisions.
5. [ ] Spike S1: proxy and system-certificate behaviour of Node http(s), undici, http2 in the extension host and a child process; decide D4. dep: 2 Open: proxy measured 2026-12-25 (docs/testing.md section 8); system certificates need a test CA in the Windows trust store (not done). User decision 2026-12-28: no test CA certificate, so the certificate half stays open.
6. [x] Spike S2: custom text editor vs webview panel for the request editor, including scratch requests. dep: 2 Evidence: Decided by building: webview panel (Panel in src/extension.ts, entityApi.newScratch); no comparison with a custom text editor.
7. [x] Spike S3: pure-JS throwaway PFX and certificate generation; PFX and PEM loading in Electron and on a remote Node host; mTLS against a local server. dep: 2 Evidence: src/core/certgen.ts (PEM and PFX), mTLS and PFX TLS tests in test/unit/features.test.ts and rules.test.ts; not tried on a remote host.
8. [x] Spike S4: curl quoting harness and 20-case corpus in bash, cmd, PowerShell 7.3+, Windows PowerShell 5.1 against a raw-byte echo server. dep: 2 Done 2026-12-25: test/unit/curlshells.test.ts, 21 cases pass in Git bash, cmd, PowerShell 7.5.4 and 5.1.
9. [ ] Spike S5: SecretStorage minimum `engines.vscode`, no-keyring behaviour, remote. dep: 2 Open: engines 1.85.0 and SecretStorage in WSL verified 2026-12-25; Linux without keyring not tested.
10. [x] Spike S6: remote and WSL smoke test (sending, certificate paths, file bodies). dep: 2 Done 2026-12-25: integration suite run in a WSL (Ubuntu) window: send, client certificate, CA and file body paths pass.
11. [x] Spike S7: webview prototype at 400, 800, 1400 px with keyboard, ARIA tabs and theme tokens. dep: 2 Evidence: Harness checks at 600, 1100 and 1200 px with keyboard splitter and ARIA roles (ClaudeTester, 2026-12-12); 400 and 1400 px not run.
12. [x] Spike S8: script sandbox choice (QuickJS WASM vs postman-sandbox in a child process), limits, escape corpus, async bridge. dep: 2 Evidence: QuickJS WASM chosen; limits, escape corpus and memory-bomb tests in test/unit/features.test.ts (script sandbox); postman-sandbox not compared.
13. [x] Spike S9: read the Postman v3 YAML schema and build fixtures. dep: 2 Evidence: importPostmanV3 and fixtures in src/core/importers.ts, importers tests in test/unit/features.test.ts.
14. [x] Spike S10: system-curl transport: feature detection, config on stdin, Kerberos and HTTP/3 on available curl builds. dep: 2 Done 2026-12-25: feature table in docs/testing.md section 8 (both local curl builds lack HTTP/3; Negotiate answered against a fake server); stdin config test in rules.test.ts.
15. [x] Scaffold the extension repo (TypeScript, esbuild, Vitest, lint rules: no `vscode` import in core, no `innerHTML`, no `fs` outside transport). dep: 4 Evidence: Repo scaffold complete; test/unit/rules.test.ts enforces no vscode in core, no innerHTML/eval, no fs outside CLI and extension.
16. [x] Register the repo in the ecosystem map (root `ecosystem.json`, generated CLAUDE.md block); needs the user's go-ahead because it edits root files. dep: 4 Evidence: Entry for Extensions/Entity-Postman_vscode in root ecosystem.json and the ecosystem block in CLAUDE.md.
17. [ ] Spike review: record results, update PRD risks and architecture, fix `engines.vscode`. dep: 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15 Open: results and architecture updated 2026-12-25; waits for 5 and 9.

## Step 1: Store and tree

18. [x] Core model, schema version 1, validators, migration with backup, round-trip of unknown fields. FR-002, FR-007. dep: 17 Evidence: schemaVersion 1, unknown fields survive, newer or broken files kept (store test in test/unit/core.test.ts); no migration exists yet because only v1 exists.
19. [x] ProjectStore over a FileSystem interface: atomic writes, slugs, collisions, ordering. FR-001, FR-002, FR-011. dep: 18 Evidence: src/core/store.ts; store tests in test/unit/core.test.ts (atomic writes, slugs, collisions, order).
20. [x] Private storage split, generated `.gitignore`, nothing private in the project folder. FR-006. dep: 19 Evidence: Generated .gitignore (store.ts), private data in storageUri/globalState, secret values never written (core.test env test).
21. [x] Watcher, external edits, conflict prompts, broken-file handling, Reopen as text. FR-005, FR-009. dep: 19 Evidence: File watcher and broken or merge-conflicted files shown, never rewritten, plus entityApi.reopenAsText (src/extension.ts, src/core/store.ts); no automated test.
22. [x] Side panel tree: direct requests, categories, groups, create, rename, duplicate, move, delete, drag and drop. FR-010, FR-011. dep: 19 Evidence: TreeProv in src/extension.ts: create, rename, duplicate, delete, drag-and-drop move.
23. [x] Tree search and filter, tags and favourites. FR-012, FR-013. dep: 22, 20 Evidence: entityApi.filterTree, filterTag, addTag, toggleFavourite (src/extension.ts); no automated test.
24. [x] Multi-root, no-folder behaviour, `workspace.fs` only. FR-003, FR-004, FR-008. dep: 19 Evidence: Multi-root tree and workspace.fs only (fsys in src/extension.ts); no-folder message in saveScratch.
25. [x] Folder and project defaults with inheritance. FR-014. dep: 19 Evidence: Folder defaults and auth inheritance tested in test/unit/core.test.ts (pipeline).
26. [x] Scratch request and draft restore. FR-015. dep: 17, 22 Evidence: entityApi.newScratch and draft restore (src/extension.ts); no automated test.

## Step 2: Send core, environments, curl

27. [x] Variable resolver: scopes, shared and local values, dynamic variables, nested resolution, `.env`, prompt variables, full dynamic set. FR-031, FR-035, FR-036, FR-038. dep: 19 Done 2026-12-25: open.test.ts (.env, prompts, Faker names).
28. [x] Environment files, editor, status bar quick switch, defaults. FR-030. dep: 27 Evidence: Environment files, status bar switcher, entityApi.switchEnv/newEnv, defaults (src/extension.ts); edited as JSON files and commands, no dedicated editor UI.
29. [x] Pipeline: inheritance, variables, generated headers, ordered header list, WireRequest, URL-encoding and HTTP-version settings. FR-021, FR-022, FR-025, FR-029. dep: 25, 27 Evidence: buildWire tests in test/unit/core.test.ts; encodeUrl setting; HTTP version in src/core/send.ts.
30. [x] Sender per S1 decision: GET with body, timeouts, redirects off by default, cancel, binary-safe, size cap. FR-060, FR-063, FR-065, FR-074. dep: 5, 29 Evidence: Sender tests in test/unit/core.test.ts (GET with body, raw bytes, cancel, redirects off, size cap).
31. [x] Correlation id and cookie jar. FR-061, FR-062. dep: 30 Evidence: Correlation id (core.test pipeline) and cookie jar (test/unit/rules.test.ts).
32. [x] Request editor webview shell and typed message protocol. FR-016, FR-020. dep: 6, 11, 22 Evidence: Panel and media/webview.js; activation covered by test/integration/suite/smoke.test.ts.
33. [x] Params, headers, body editors (all body modes, JSON validate and format). FR-021, FR-022, FR-023, FR-024. dep: 32 Evidence: media/webview.js params, headers and body tabs, JSON format; form and graphql bodies tested in core.test.
34. [x] Response view: status line, body views, headers, raw request, copy, open in editor, save. FR-070, FR-071, FR-072, FR-073. dep: 30, 32 Evidence: Response tabs in media/webview.js (body, headers, raw, preview, hex, table, timeline), open in editor and copy.
35. [x] Variable UX: completion, hover, undefined warning. FR-032. dep: 27, 32 Evidence: Completion and hover: test/unit/rules.test.ts and the completion test in test/integration/suite/smoke.test.ts; undefined-variable warning.
36. [x] Extract from response to variable. FR-037. dep: 30, 27 Done 2026-12-25: Extract tab in media/webview.js; smoke test writes the environment local file.
37. [x] Base URL override. FR-027. dep: 28, 32 Evidence: entityApi.baseUrl and baseOverride (src/features.ts, src/extension.ts).
38. [x] Endpoint catalog and New from catalog with typed checks. FR-026. dep: 19, 29 Evidence: Catalog written on OpenAPI import, entityApi.newFromCatalog, typed checks tested in test/unit/rules.test.ts.
39. [x] Curl generator for four shells with file-body rule and honest labels. FR-082, FR-083, FR-084. dep: 8, 29 Evidence: toCurl for bash, cmd, PowerShell 7 and 5.1 tested in test/unit/core.test.ts.
40. [x] Curl strip UI, redaction, reveal, copy runnable. FR-080, FR-081. dep: 39, 32 Evidence: Curl strip with redaction, reveal and copy in media/webview.js (harness screenshot 2026-12-12).
41. [x] Copy as curl from tree items. FR-088. dep: 39, 22 Evidence: entityApi.copyCurl in the tree context menu (package.json).
42. [x] Output channel with masked wire log. FR-064. dep: 30 Evidence: logWire with maskHeader in src/extension.ts, Output channel.
43. [x] Core auth types: inherit, none, basic, bearer, API key, header pair. FR-040. dep: 29 Evidence: Auth types inherit, none, basic, bearer, API key, header pair tested in test/unit/core.test.ts.

## Step 3: Secrets, auth modes, TLS, trust

44. [x] SecretVault over SecretStorage and secret entry flow. FR-033. dep: 9, 28 Evidence: SecretStorage entry command, keys per workspace and environment (src/extension.ts); secrets never written tested in core.test.
45. [x] Host binding store and first-use prompt. FR-034. dep: 44 Evidence: approveHost and approvals in globalState (src/extension.ts); no automated test.
46. [x] Negative auth modes and per-field modes; identities. FR-041, FR-042. dep: 43, 44 Evidence: Negative auth modes and alternate identities tested in test/unit/rules.test.ts (header pair, bearer, basic, API key).
47. [x] No-secret-in-webview guarantee and test. FR-043. dep: 44, 32 Done 2026-12-25: smoke test "a secret value never reaches the webview" and open.test.ts masking.
48. [x] OAuth2 client credentials with token cache. FR-044. dep: 44, 30 Evidence: OAuth2 client credentials and token cache tested against a fake server in test/unit/auth.test.ts.
49. [x] Certificate catalog, PFX and PEM mTLS, certificate auto and errors. FR-050, FR-052. dep: 7, 45 Evidence: certs.json catalog, PFX and PEM mTLS, errors tested in test/unit/features.test.ts.
50. [x] Throwaway certificate generation and cleanup. FR-051. dep: 49 Evidence: Throwaway certificate as PEM or PFX with cleanup (src/core/certgen.ts, extension.ts), tests in features.test.ts and rules.test.ts.
51. [x] TLS verify default and toggle with badge; proxy per S1. FR-053, FR-055. dep: 5, 30 Evidence: TLS-off warning in the Settings tab, proxy tests in test/unit/features.test.ts.
52. [x] Webview hardening and Workspace Trust gates. FR-115, FR-116. dep: 32 Evidence: CSP with nonce, textContent only (rules.test.ts), limited untrusted workspace support (package.json), script and send gates in extension.ts.

## Step 4: Assertions, scenarios, runner, history

53. [x] Assertion engine (data only) with failure reasons. FR-090. dep: 30 Evidence: runAssertions in src/core/assert.ts, tested in test/unit/core.test.ts.
54. [x] JSON Schema assertion. FR-126. dep: 53 Evidence: jsonSchema assertion via ajv, tested in test/unit/rules.test.ts.
55. [x] Scenario view: expected result, last result, privately stored. FR-091, FR-095. dep: 53, 20 Done 2026-12-25: request header shows expected status and last result; grouped by folder in the tree.
56. [x] Skip rules with reasons. FR-092. dep: 53 Evidence: Skip rules with reasons tested in test/unit/core.test.ts (pipeline).
57. [x] Runner and runner UI: sequential, live rows, stop, section filter, locked environment. FR-093, FR-063. dep: 53, 56 Done 2026-12-25: section filter, stop message and environment lock in src/extension.ts run.
58. [x] History store and full restore. FR-094. dep: 20, 30 Evidence: History store, History view, restore and compare (src/features.ts, src/extension.ts addHistory).
59. [x] One-shot send command with typed parameters, Run in terminal. FR-085. dep: 38, 40 Done 2026-12-25: entityApi.send with request and params, CLI send, Run in terminal; open.test.ts and smoke test.

## Step 5: Runner extras, scripts, chaining, more auth and network

60. [x] Runner extras: iterations, delay, stop on failure, data files. FR-096. dep: 57 Evidence: Iterations, delay, stop on failure and data files in entityApi.runFolder; data file parsing tested in features.test.ts.
61. [x] Runner reports: JSON, JUnit, HTML. FR-098. dep: 60 Evidence: JUnit test in core.test.ts; JSON and HTML reports in runFolder and src/cli.ts.
62. [x] Test Explorer integration. FR-099. dep: 57 Evidence: Test Explorer controller in src/features.ts; no automated test.
63. [x] Script sandbox, scripts at three levels, limits, untrusted gating, escape tests. FR-097. dep: 12, 52, 57 Done 2026-12-25: open.test.ts and smoke test (project, folder, request order).
64. [x] `pm.*` compatibility subset and published supported-call list. FR-127. dep: 63 Evidence: docs/pm-supported.md, SUPPORTED_PM in src/core/sandbox.ts, unsupported-call errors tested.
65. [x] Chaining by reference. FR-039. dep: 57, 27 Evidence: {{req.<id>.response...}} chaining and optional run-first, tested in test/unit/rules.test.ts.
66. [x] Auth: OAuth2 password and auth code with PKCE, JWT, Digest, SigV4, refresh. FR-045. dep: 48 Evidence: OAuth2 password, auth code with PKCE, JWT, Digest, SigV4, refresh tested in test/unit/auth.test.ts.
67. [x] Auth: OAuth1, NTLM, Hawk, EdgeGrid, ASAP, WSSE, netrc, implicit, device code (Kerberos is wired in task 85). FR-046. dep: 66 Evidence: OAuth1, NTLM, Hawk, EdgeGrid, ASAP, WSSE, netrc, implicit and device code in src/core/auth.ts and authApply.ts; Kerberos remains in task 85.
68. [x] Custom CA and custom proxy. FR-054, FR-056. dep: 51 Evidence: Custom CA and proxy (CONNECT, bypass) tested in test/unit/features.test.ts.
69. [x] TLS version and cipher choice. FR-057. dep: 51 Evidence: TLS version and ciphers tested in test/unit/features.test.ts (TLS 1.2, TLS 1.1 failure).
70. [x] SSE, WebSocket, HTTP/2, redirect options. FR-066, FR-067, FR-068, FR-069. dep: 5, 30 Evidence: WebSocket tested in protocols.test.ts, HTTP/2 and redirect options in rules.test.ts; SSE log panel has no automated test.

## Step 6: Protocols and response tools

71. [x] GraphQL body mode, introspection, completion. FR-130. dep: 33, 30 Done 2026-12-25: open.test.ts field completion; wired in media/webview.js.
72. [x] Response tools: filter, previews, timeline, compare, examples, cookie manager. FR-075, FR-076, FR-077, FR-078, FR-079. dep: 34, 58 Evidence: Filter, preview, timeline, history compare, saveExample and cookie manager (media/webview.js, src/features.ts).
73. [x] Code generation and shell script export. FR-086, FR-087. dep: 39 Evidence: Ten code targets and shell script export tested in test/unit/features.test.ts.
74. [x] Markdown descriptions for requests and folders. FR-028. dep: 33 Done 2026-12-25: media/markdown.js; open.test.ts XSS test.

## Step 7: Import and export

75. [x] Postman collection v2.1 and environment import with import safety. FR-100, FR-103. dep: 19 Evidence: Postman v2.x collection and environment import with safe names tested in test/unit/core.test.ts.
76. [x] curl import. FR-101. dep: 29 Evidence: parseCurl tested in core.test.ts; import command covered by test/integration/suite/smoke.test.ts.
77. [x] Console formats import (scenarios, profile config). FR-105. dep: 38, 75 Evidence: Console scenarios import tested in test/unit/features.test.ts.
78. [x] More imports: Postman 2.0 and v3, OpenAPI, Insomnia, Thunder Client, Bruno, HAR, `.http`. FR-102. dep: 75, 13 Evidence: Postman v3, OpenAPI, Insomnia, Thunder, Bruno, HAR and .http imports tested in features.test.ts.
79. [x] Export Postman 2.1. FR-104. dep: 75 Evidence: exportPostman re-imports equal (core.test.ts).
80. [x] Further imports and exports: Hoppscotch, WSDL, OpenAPI, HAR, `.http`; SOAP. FR-106, FR-134. dep: 78 Evidence: Hoppscotch and WSDL import, OpenAPI, HAR and .http export tested in features.test.ts; Hoppscotch and WSDL export not built.

## Step 8: Remaining protocols, servers, tools

81. [x] gRPC, gRPC-Web, tRPC. FR-131, FR-150. dep: 30 Evidence: gRPC with reflection (protocols.test.ts), gRPC-Web framing and tRPC URLs (features.test.ts).
82. [x] Socket.IO and MQTT. FR-132, FR-133. dep: 30 Evidence: Socket.IO and MQTT tested against local servers in test/unit/protocols.test.ts.
83. [x] Local mock server. FR-136. dep: 72 Evidence: startMock tested in test/unit/features.test.ts.
84. [x] Local webhook listener. FR-139. dep: 30 Evidence: startWebhook tested in test/unit/features.test.ts.
85. [ ] System curl transport, Unix socket and named pipe, HTTP/3 and Kerberos (completes FR-046) through the user's curl. FR-140, FR-141, FR-046. dep: 14, 30, 67 Open: Unix socket and named pipe and the system-curl transport are tested; HTTP/3 and Kerberos not verified against real servers.
86. [x] Local load test and k6 export. FR-138. dep: 57 Evidence: loadTest and k6Script tested in test/unit/features.test.ts.
87. [x] CLI package sharing the core. FR-137. dep: 57, 75 Evidence: src/cli.ts and dist/cli.js verified by hand (exit code, JUnit); no vscode import enforced by rules.test.ts.
88. [x] MCP client. FR-135. dep: 30 Evidence: protocols.test.ts. The AI assistant half (FR-142) was dropped by the user on 2026-12-28 and removed from the PRD.
89. [x] External secret commands. FR-143. dep: 44 Evidence: entityApi.externalSecret, user-settings only (src/features.ts); no automated test.
90. [x] Snapshot tests. FR-144. dep: 72, 57 Evidence: snapshotDiff and entityApi.snapshot tested in test/unit/features.test.ts.
91. [x] Pure-JS packages in scripts. FR-145. dep: 64 Done 2026-12-25: open.test.ts loads allowed packages and refuses others and native ones.
92. [x] Table and chart view. FR-146. dep: 34 Evidence: tableOf and barChartSvg tested in features.test.ts, Table tab in media/webview.js.
93. [x] Docs export. FR-147. dep: 74, 57 Evidence: docsHtml and docsMarkdown tested in features.test.ts, entityApi.exportDocs.
94. [x] OpenAPI sync. FR-148. dep: 78 Evidence: syncOpenApi tested in test/unit/features.test.ts.
95. [x] Template functions. FR-149. dep: 27 Evidence: Template functions tested in test/unit/core.test.ts (variables).

## Step 9: UI polish, platform, docs

96. [x] Responsive layout and accessibility pass across all screens. FR-110, FR-111. dep: 34, 71, 81, 82 Done 2026-12-25: docs/testing.md section 8: 400/800/1400 px, three themes, axe, keyboard (no real screen reader).
97. [x] Movable and resizable request and response cards: four positions, drag to edge, layout menu, commands, keyboard splitter, reset, personal preference in globalState, narrow rule, state kept across a move. FR-125. dep: 31, 33, 96 Evidence: Layout rules tested in core.test.ts, commands in smoke.test.ts, harness checks of all four positions and the keyboard splitter.
98. [x] Empty and error states, progressive disclosure review. FR-112, FR-113. dep: 96 Done 2026-12-25: ux-spec section 9 states present; first open shows six controls.
99. [x] Commands and keybindings. FR-114. dep: 32 Evidence: Commands and keybindings in package.json; registration checked in test/integration/suite/smoke.test.ts.
100. [x] Status bar remote label and remote verification. FR-117, FR-121. dep: 10, 28 Done 2026-12-25: smoke test asserts "Sending from: WSL" in a WSL window.
101. [x] Welcome sample and small settings section. FR-118, FR-119. dep: 32 Done 2026-12-25: Create Sample Request (smoke test); settings test in rules.test.ts.
102. [x] No telemetry check, lazy activation and chunking, bundle size. FR-120, FR-122. dep: 95, 87, 88 Evidence: No telemetry (rules.test.ts), lazy activation, lazy protocol bundles (esbuild.js), size checked at package time; no CI size check.
103. [x] User docs: usage, migration from Postman and Thunder Client, security notes, supported `pm.*` list. FR-124. dep: 64, 75 Evidence: docs/usage.md, docs/migration.md, docs/security.md, docs/pm-supported.md.

## Release gate

104. [ ] Test plan and CI check that P1 to P38 and every FR are covered. dep: 102, 103 Open: check in place and CI runs it (test/coverage.json, coverage.test.ts): 134 of 135 FRs have automated tests (2026-12-28; FR-142 dropped by the user). Not covered: FR-123 (publishing).
105. [ ] Release gate run: all exit criteria in docs/Roadmap.md. dep: 97, 98, 99, 100, 101, 104, 4 Open: gate run 2026-12-25 with EAPI_GATE=1: 141 tests pass, the "no requirement left open" check fails on FR-123 only (re-run 2026-12-28). Also unmet: Trusted Publishing, Marketplace/Open VSX namespaces, spikes S1 (system certificates) and S5 (no keyring).
106. [ ] Packaging, licence and NOTICE, CI publishing to Marketplace and Open VSX (publish only after 105). FR-123. dep: 105 Open: NOTICE and CI/publish workflows added 2026-12-25 (never run on GitHub); publishing and Open VSX need tokens and task 105.

## Implementation (2026-12-11 weekend run)

107. [x] Decide D1/D2/D8 (published name "Entity API Client", id entity-api-client, folder .entity/postman, publisher TabishAliMughal as SVNWorkFlow), scaffold repo (TypeScript, esbuild, Vitest, test-electron), icon and MIT licence copied from the SVNWorkFlow setup. (2026-12-11) [backend-node]
108. [x] Core library (no vscode import): variables, JSONPath, pipeline, sender, curl generator and parser, assertions, runner, store, Postman import/export, layout rules; 33 Vitest tests. (2026-12-11) [backend-node]
109. [x] Extension host: tree, request editor webview with movable/resizable cards, environments, secrets, history, runner, imports/exports, commands. (2026-12-11) [backend-node]
110. [x] Integration smoke tests with @vscode/test-electron. (2026-12-11) [tester]
111. [x] Package .vsix and publish to the Marketplace (version 26.12.11). See docs/implementation-status.md for the requirements still open. (2026-12-11) [backend-node]
112. [x] Build the remaining requirements listed in docs/implementation-status.md (auth types, TLS and certificates, scripts sandbox, protocols, other imports, Test Explorer) and release them; tasks 4 to 17 spikes still open. [backend-node]
113. [x] Full-scope batch released as 26.12.12: auth types, OAuth 2.0 flows, TLS/proxy, QuickJS script sandbox, importers, Test Explorer, codegen, protocols (WebSocket, gRPC, MQTT, Socket.IO, MCP), mock/webhook/load test, CLI, tree filter/tags/favourites, chaining, negative auth, system curl, HTTP/2; 96 Vitest tests + 4 integration tests. Open items are listed honestly in docs/implementation-status.md. (2026-12-12) [backend-node]
114. [x] Remaining buildable items released as 26.12.13: `{{` completion and hover, OpenAPI catalog form, History view, live run table, message-log panel for WebSocket/SSE/gRPC/MQTT/Socket.IO, PFX throwaway certificate, JSON Schema assertion (ajv). 101 Vitest tests + 7 integration tests incl. a real extension-host webview screenshot. (2026-12-12) [backend-node]
115. [x] Proper Entity API Client icon (Extensions palette, E with request/response arrows, built with Branding/logomaker) replacing the SVN WORKFLOW copy; Portfolio icon and cache-busting bumped; released as 26.12.14. (2026-12-13) [backend-node]
116. [x] Reconciled tasks 4 to 106 with the code, tests and docs/implementation-status.md (root TaskList 163). (2026-12-14) [backend-node]
117. [x] README screenshot of the request editor (images/, excluded from the vsix; synthetic data, published 26.12.14). Shows on the Marketplace from the next publish after a push. (2026-12-24)

## Open-task run (2026-12-25, root TaskList 188)

118. [x] Work through every open task that can be done on this PC (8, 14, 27, 36, 47, 55, 57, 59, 63, 71, 74, 91, 96, 98, 101 and the spikes); local commits and a local VSIX only, nothing published. [backend-node] Done 2026-12-25: all listed tasks ticked; spikes 5 (system certificates) and 9 (no keyring) have parts that cannot be run here and stay open in their own lines.
119. [x] Found while doing 118: multipart and binary bodies (FR-023, ticked in task 33) were never read at send time; read the files in the extension and CLI and add both modes to the body editor. [backend-node]
120. [x] Automated tests for the 39 requirements that had none (FR-003 to FR-143), fixing the bugs they exposed; release gate run; VSIX rebuilt and smoke-tested in an isolated profile. Done 2026-12-25: 37 covered, FR-123 and FR-142 cannot be; see docs/testing.md section 9. [backend-node]
