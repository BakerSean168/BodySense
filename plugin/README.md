# BodySense offline plugin

The standalone app is retained. This package uses a separate React embed entry
and Go sidecar; no Supabase, PostgreSQL, Redis, remote account or production data
is used. The plugin includes a local questionnaire, equipment inventory, user-authored
records, image/report attachments and manual notes. OCR, PDF rendering, video
and automatic episodic memory remain excluded. The MemoFlow host owns identity
and light/dark mode; BodySense uses its native palette. Plugin 0.2.0 requires
MemoFlow plugin API 1.1.0, which isolates owner-UI-only capabilities from Agent
MCP and host cards.

## Build and install

Run `pnpm nx run @bodysense/web:embed`, then
`node scripts/plugin/package.mjs 0.2.0` (the argument must equal
`manifest.version`; publish under the independent GitHub tag
`bodysense-plugin-v0.2.0`). The latter builds Go binaries for
Linux/macOS/Windows amd64/arm64, stages the package, and writes checksums.json
with sha256 and size for **every** file except checksums.json itself.
It verifies the staged bytes before creating dist/plugin/bodysense.body-0.2.0.tar.gz.
Upload that archive as a GitHub Release asset. Install using
`BakerSean168/BodySense@bodysense-plugin-v0.2.0`; use the explicit plugin tag because the standalone application has its own releases.
The source tree is not a prebuilt package: source-only tag fallback must be
rejected when declared UI/binaries are missing. No install-time build is allowed.
First-party packages require digest checks; signatures are not yet mandatory.

## Host seams

TODO(宿主接口): bind adapter.json to S3 supervisor: supply trusted absolute
profile data/assets paths, launch the matching verified binary, initialize MCP,
ping before publishing tools, close stdin and wait on disable, then kill on timeout.
Never expose this upstream provider as a separate Agent MCP server. Register the
three explicit mappings in PluginToolRegistry under memoflow-local.

TODO(宿主接口): freeze S1 manifest and bridge serialization against the plan;
current host draft uses different activation/ui.bridge/network representations.
No host internal imports or speculative capability messages are used here.

TODO(宿主接口): S2 context.write must accept only exact user-confirmed assessment
and plan summaries matching context/schema.json. Metric/injury are declared
object types, but are not published in this first closure. No full health history.
Retention days are deliberately unset pending product decision. Disabled datasets
remain readable by default; dataset opt-out, uninstall and delete belong to host.

Task proposal/outbox receipts, Goal–assessment external Relation, host native
summary card, iframe lifecycle and context indexing/BYOA are host integration
work. No success receipts are synthesized while those interfaces are unavailable.

The host owns backup/export/delete coordination. The sidecar must be stopped
before profile deletion or file backup. Assets remain in the profile private
asset directory, never in the shared code cache.
