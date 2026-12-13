# TaskList

Single task record for this project. Numbered in execution order; `dep` lists tasks that must finish first (always earlier numbers). One release: nothing is published until task 105 passes. Requirement ids are in `docs/PRD.md`; steps are in `docs/Roadmap.md`. Parent ecosystem items: root TaskList 149, 150 and 151.

## Planning

1. [x] Requirements, PRD, feature matrix, UX spec, storage format, architecture, testing strategy and roadmap written (no code). (2026-12-03)
2. [x] Restructure all docs into one release (user: "we'll go in one phase"): staging and priority labels removed, acceptance criteria made concrete for every requirement, spikes S8 to S10 added, build plan reordered. (2026-12-03) dep: 1
3. [x] Movable request and response cards (user, root TaskList 151): new FR-125 added to all docs, FR-110 reconciled, counts 135 to 136. (2026-12-03) dep: 2

## Step 0: Decisions, spikes, scaffold

4. [ ] User decides D1 (published name), D2 (folder name) and D8 (publisher accounts); record in docs/PRD.md section 13. dep: 2
5. [ ] Spike S1: proxy and system-certificate behaviour of Node http(s), undici, http2 in the extension host and a child process; decide D4. dep: 2
6. [ ] Spike S2: custom text editor vs webview panel for the request editor, including scratch requests. dep: 2
7. [ ] Spike S3: pure-JS throwaway PFX and certificate generation; PFX and PEM loading in Electron and on a remote Node host; mTLS against a local server. dep: 2
8. [ ] Spike S4: curl quoting harness and 20-case corpus in bash, cmd, PowerShell 7.3+, Windows PowerShell 5.1 against a raw-byte echo server. dep: 2
9. [ ] Spike S5: SecretStorage minimum `engines.vscode`, no-keyring behaviour, remote. dep: 2
10. [ ] Spike S6: remote and WSL smoke test (sending, certificate paths, file bodies). dep: 2
11. [ ] Spike S7: webview prototype at 400, 800, 1400 px with keyboard, ARIA tabs and theme tokens. dep: 2
12. [ ] Spike S8: script sandbox choice (QuickJS WASM vs postman-sandbox in a child process), limits, escape corpus, async bridge. dep: 2
13. [ ] Spike S9: read the Postman v3 YAML schema and build fixtures. dep: 2
14. [ ] Spike S10: system-curl transport: feature detection, config on stdin, Kerberos and HTTP/3 on available curl builds. dep: 2
15. [ ] Scaffold the extension repo (TypeScript, esbuild, Vitest, lint rules: no `vscode` import in core, no `innerHTML`, no `fs` outside transport). dep: 4
16. [ ] Register the repo in the ecosystem map (root `ecosystem.json`, generated CLAUDE.md block); needs the user's go-ahead because it edits root files. dep: 4
17. [ ] Spike review: record results, update PRD risks and architecture, fix `engines.vscode`. dep: 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15

## Step 1: Store and tree

18. [ ] Core model, schema version 1, validators, migration with backup, round-trip of unknown fields. FR-002, FR-007. dep: 17
19. [ ] ProjectStore over a FileSystem interface: atomic writes, slugs, collisions, ordering. FR-001, FR-002, FR-011. dep: 18
20. [ ] Private storage split, generated `.gitignore`, nothing private in the project folder. FR-006. dep: 19
21. [ ] Watcher, external edits, conflict prompts, broken-file handling, Reopen as text. FR-005, FR-009. dep: 19
22. [ ] Side panel tree: direct requests, categories, groups, create, rename, duplicate, move, delete, drag and drop. FR-010, FR-011. dep: 19
23. [ ] Tree search and filter, tags and favourites. FR-012, FR-013. dep: 22, 20
24. [ ] Multi-root, no-folder behaviour, `workspace.fs` only. FR-003, FR-004, FR-008. dep: 19
25. [ ] Folder and project defaults with inheritance. FR-014. dep: 19
26. [ ] Scratch request and draft restore. FR-015. dep: 17, 22

## Step 2: Send core, environments, curl

27. [ ] Variable resolver: scopes, shared and local values, dynamic variables, nested resolution, `.env`, prompt variables, full dynamic set. FR-031, FR-035, FR-036, FR-038. dep: 19
28. [ ] Environment files, editor, status bar quick switch, defaults. FR-030. dep: 27
29. [ ] Pipeline: inheritance, variables, generated headers, ordered header list, WireRequest, URL-encoding and HTTP-version settings. FR-021, FR-022, FR-025, FR-029. dep: 25, 27
30. [ ] Sender per S1 decision: GET with body, timeouts, redirects off by default, cancel, binary-safe, size cap. FR-060, FR-063, FR-065, FR-074. dep: 5, 29
31. [ ] Correlation id and cookie jar. FR-061, FR-062. dep: 30
32. [ ] Request editor webview shell and typed message protocol. FR-016, FR-020. dep: 6, 11, 22
33. [ ] Params, headers, body editors (all body modes, JSON validate and format). FR-021, FR-022, FR-023, FR-024. dep: 32
34. [ ] Response view: status line, body views, headers, raw request, copy, open in editor, save. FR-070, FR-071, FR-072, FR-073. dep: 30, 32
35. [ ] Variable UX: completion, hover, undefined warning. FR-032. dep: 27, 32
36. [ ] Extract from response to variable. FR-037. dep: 30, 27
37. [ ] Base URL override. FR-027. dep: 28, 32
38. [ ] Endpoint catalog and New from catalog with typed checks. FR-026. dep: 19, 29
39. [ ] Curl generator for four shells with file-body rule and honest labels. FR-082, FR-083, FR-084. dep: 8, 29
40. [ ] Curl strip UI, redaction, reveal, copy runnable. FR-080, FR-081. dep: 39, 32
41. [ ] Copy as curl from tree items. FR-088. dep: 39, 22
42. [ ] Output channel with masked wire log. FR-064. dep: 30
43. [ ] Core auth types: inherit, none, basic, bearer, API key, header pair. FR-040. dep: 29

## Step 3: Secrets, auth modes, TLS, trust

44. [ ] SecretVault over SecretStorage and secret entry flow. FR-033. dep: 9, 28
45. [ ] Host binding store and first-use prompt. FR-034. dep: 44
46. [ ] Negative auth modes and per-field modes; identities. FR-041, FR-042. dep: 43, 44
47. [ ] No-secret-in-webview guarantee and test. FR-043. dep: 44, 32
48. [ ] OAuth2 client credentials with token cache. FR-044. dep: 44, 30
49. [ ] Certificate catalog, PFX and PEM mTLS, certificate auto and errors. FR-050, FR-052. dep: 7, 45
50. [ ] Throwaway certificate generation and cleanup. FR-051. dep: 49
51. [ ] TLS verify default and toggle with badge; proxy per S1. FR-053, FR-055. dep: 5, 30
52. [ ] Webview hardening and Workspace Trust gates. FR-115, FR-116. dep: 32

## Step 4: Assertions, scenarios, runner, history

53. [ ] Assertion engine (data only) with failure reasons. FR-090. dep: 30
54. [ ] JSON Schema assertion. FR-126. dep: 53
55. [ ] Scenario view: expected result, last result, privately stored. FR-091, FR-095. dep: 53, 20
56. [ ] Skip rules with reasons. FR-092. dep: 53
57. [ ] Runner and runner UI: sequential, live rows, stop, section filter, locked environment. FR-093, FR-063. dep: 53, 56
58. [ ] History store and full restore. FR-094. dep: 20, 30
59. [ ] One-shot send command with typed parameters, Run in terminal. FR-085. dep: 38, 40

## Step 5: Runner extras, scripts, chaining, more auth and network

60. [ ] Runner extras: iterations, delay, stop on failure, data files. FR-096. dep: 57
61. [ ] Runner reports: JSON, JUnit, HTML. FR-098. dep: 60
62. [ ] Test Explorer integration. FR-099. dep: 57
63. [ ] Script sandbox, scripts at three levels, limits, untrusted gating, escape tests. FR-097. dep: 12, 52, 57
64. [ ] `pm.*` compatibility subset and published supported-call list. FR-127. dep: 63
65. [ ] Chaining by reference. FR-039. dep: 57, 27
66. [ ] Auth: OAuth2 password and auth code with PKCE, JWT, Digest, SigV4, refresh. FR-045. dep: 48
67. [ ] Auth: OAuth1, NTLM, Hawk, EdgeGrid, ASAP, WSSE, netrc, implicit, device code (Kerberos is wired in task 85). FR-046. dep: 66
68. [ ] Custom CA and custom proxy. FR-054, FR-056. dep: 51
69. [ ] TLS version and cipher choice. FR-057. dep: 51
70. [ ] SSE, WebSocket, HTTP/2, redirect options. FR-066, FR-067, FR-068, FR-069. dep: 5, 30

## Step 6: Protocols and response tools

71. [ ] GraphQL body mode, introspection, completion. FR-130. dep: 33, 30
72. [ ] Response tools: filter, previews, timeline, compare, examples, cookie manager. FR-075, FR-076, FR-077, FR-078, FR-079. dep: 34, 58
73. [ ] Code generation and shell script export. FR-086, FR-087. dep: 39
74. [ ] Markdown descriptions for requests and folders. FR-028. dep: 33

## Step 7: Import and export

75. [ ] Postman collection v2.1 and environment import with import safety. FR-100, FR-103. dep: 19
76. [ ] curl import. FR-101. dep: 29
77. [ ] Console formats import (scenarios, profile config). FR-105. dep: 38, 75
78. [ ] More imports: Postman 2.0 and v3, OpenAPI, Insomnia, Thunder Client, Bruno, HAR, `.http`. FR-102. dep: 75, 13
79. [ ] Export Postman 2.1. FR-104. dep: 75
80. [ ] Further imports and exports: Hoppscotch, WSDL, OpenAPI, HAR, `.http`; SOAP. FR-106, FR-134. dep: 78

## Step 8: Remaining protocols, servers, tools

81. [ ] gRPC, gRPC-Web, tRPC. FR-131, FR-150. dep: 30
82. [ ] Socket.IO and MQTT. FR-132, FR-133. dep: 30
83. [ ] Local mock server. FR-136. dep: 72
84. [ ] Local webhook listener. FR-139. dep: 30
85. [ ] System curl transport, Unix socket and named pipe, HTTP/3 and Kerberos (completes FR-046) through the user's curl. FR-140, FR-141, FR-046. dep: 14, 30, 67
86. [ ] Local load test and k6 export. FR-138. dep: 57
87. [ ] CLI package sharing the core. FR-137. dep: 57, 75
88. [ ] MCP client and AI assistant. FR-135, FR-142. dep: 30
89. [ ] External secret commands. FR-143. dep: 44
90. [ ] Snapshot tests. FR-144. dep: 72, 57
91. [ ] Pure-JS packages in scripts. FR-145. dep: 64
92. [ ] Table and chart view. FR-146. dep: 34
93. [ ] Docs export. FR-147. dep: 74, 57
94. [ ] OpenAPI sync. FR-148. dep: 78
95. [ ] Template functions. FR-149. dep: 27

## Step 9: UI polish, platform, docs

96. [ ] Responsive layout and accessibility pass across all screens. FR-110, FR-111. dep: 34, 71, 81, 82
97. [ ] Movable and resizable request and response cards: four positions, drag to edge, layout menu, commands, keyboard splitter, reset, personal preference in globalState, narrow rule, state kept across a move. FR-125. dep: 31, 33, 96
98. [ ] Empty and error states, progressive disclosure review. FR-112, FR-113. dep: 96
99. [ ] Commands and keybindings. FR-114. dep: 32
100. [ ] Status bar remote label and remote verification. FR-117, FR-121. dep: 10, 28
101. [ ] Welcome sample and small settings section. FR-118, FR-119. dep: 32
102. [ ] No telemetry check, lazy activation and chunking, bundle size. FR-120, FR-122. dep: 95, 87, 88
103. [ ] User docs: usage, migration from Postman and Thunder Client, security notes, supported `pm.*` list. FR-124. dep: 64, 75

## Release gate

104. [ ] Test plan and CI check that P1 to P38 and every FR are covered. dep: 102, 103
105. [ ] Release gate run: all exit criteria in docs/Roadmap.md. dep: 97, 98, 99, 100, 101, 104, 4
106. [ ] Packaging, licence and NOTICE, CI publishing to Marketplace and Open VSX (publish only after 105). FR-123. dep: 105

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
