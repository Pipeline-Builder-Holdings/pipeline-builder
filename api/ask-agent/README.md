# ask-agent

The Ask assistant: documentation-grounded how-to answers, and a tool-calling agent that reads the platform as the calling user and DRAFTS changes for them to review. The API gateway (nginx) routes `/api/ask-agent/*` here. The service has no database — conversation state is client-held and the grounding corpus is the bundled `docs/` tree.

## Responsibilities

- Answers how-to questions from a BM25 index over the product docs (`docs/**/*.md`, minus the contributor-only docs), plain or streamed over SSE.
- Runs the agent: diagnosis tools (pipeline runs, plugin builds, notification delivery, plugin installs, quota headroom, DORA drivers), a compliance dry-run, and `propose_*` tools that return reviewable drafts — new pipelines/plugins/templates, edits, install changes, compliance exemptions and allowlisted org settings. Nothing is written here; the user applies a draft through their own session.
- Every agent tool forwards the CALLER's bearer token (plus a signed on-behalf marker so peers do not bill the hop as extra apiCalls), so the owning service re-checks permissions, tenancy, compliance and quota. The one exception is the instance-wide email switch, read on ask-agent's own service identity.
- Answers only with the Platform model: never an organization's saved AI key, never a key the user types. While the Platform model is disabled or outside its window (or Ask is off), a question is refused with 503 `ASK_DISABLED` / `ASK_SCHEDULED_OFF` and the panel offers help topics only.
- Meters AI spend: each turn resolves its model first, then reserves its `aiCalls` slot (the model's weight; nothing for an impersonation session or a weight-0 model), keeps it once the request is sent to the provider (an abort, a timeout or a provider error afterwards does not refund) and refunds it only on a failure before the send. Secret values in tool results (pipeline `env`/`buildArgs`, source tokens, secret-named fields) never reach the model: they are replaced with `[REDACTED:<tag>]` placeholders, and an edit draft restores the real values behind them — a placeholder that matches no current secret, or a model-written value over an existing secret, declines the draft. Delegated and in-process generations pay their own slots, capped per turn.
- Explains a Platform model that is off on its schedule window instead of surfacing a raw connection error.
- Hosts the Platform model's Bedrock proxy for the services with no Bedrock grant of their own: message (offers sentiment) on every target, and plugin on aws/ec2 (plugin has no instance-metadata access there). It signs each call with ask-agent's own credentials.

## Endpoints

All `/ask-agent` routes require auth + org and any of `pipelines:read` / `plugins:read` / `templates:read`, and all but `/feedback` the `ai_generation` feature. Beyond that they differ:

- The three question routes (`POST /ask-agent`, `/ask-agent/stream`, `/ask-agent/agent/stream`) share the per-org Ask limit (`ASK_RATE_LIMIT_PER_MIN`), reserve an `aiCalls` slot, and meter one apiCall per 2xx.
- `POST /ask-agent/feedback` meters one apiCall per 2xx but calls no model and does not draw from the Ask limit.
- `GET /ask-agent/availability` is quota-exempt (neither billed nor refused on apiCalls), with its own per-user cap (`ASK_AVAILABILITY_RATE_LIMIT_PER_MIN`).
- `POST /ask-agent/draft-outcome` sits outside both the Ask limit and apiCalls (an outcome is not an Ask), with its own per-user cap (`ASK_DRAFT_OUTCOME_RATE_LIMIT_PER_MIN`) and a single-use draft id.

Nginx routes the browser's `/api/ask-agent/*` here. The internal Bedrock proxy is not routed by nginx: message and plugin call it directly, by the Service address.

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/ask-agent/availability` | Whether a question can be answered right now (`disabled-by-deployment`, `disabled`, `ask-scheduled-off`, `platform-model-disabled`, `scheduled-off`; help topics only in each case) — a prediction, no model is contacted (`ai_generation`) |
| POST | `/ask-agent/feedback` | Rate an answer, or count a help search that found nothing. No free text by construction |
| POST | `/ask-agent/draft-outcome` | Report what became of an AI draft (accepted / edited / discarded) for the AI usage report, redeeming the draft's single-use id. Counted per org and feature in the quota service, never audited per person |
| POST | `/ask-agent` | Grounded how-to answer on the Platform model (`ai_generation`, org AI enabled). Body `{ query, history?, repoToken? }`; any other field, such as `provider` or `apiKey`, is a 400 |
| POST | `/ask-agent/stream` | The same, as SSE: `sources`, `token`…, `done` |
| POST | `/ask-agent/agent/stream` | The agent turn as SSE: `token`, `tool-call`, `sources`, `proposal`, `done` |
| POST | `/internal/bedrock/model/:modelId/:operation` | Internal (`internal(message,plugin)`): the Platform model's Bedrock proxy, for message on every target and plugin on aws/ec2. Only `converse` / `converse-stream` for a profile in `AI_BEDROCK_PROFILES`, SigV4-signed with ask-agent's credentials |

## Configuration

| Variable | Purpose | Default |
|----------|---------|---------|
| `ASK_AGENT_ENABLED` | Exactly `true` or `false`. `false` refuses every question (503 `ASK_DISABLED`) and the panel offers help topics only; the service still runs, for the Bedrock proxy | `true` |
| `ASK_AGENT_SCHEDULE_ENABLED` | Ask's own weekly window (`false` = 24/7). Refused at boot and at deploy while `ASK_AGENT_ENABLED=false` or `PLATFORM_MODEL_ENABLED` is not true, since Ask could never answer | `false` |
| `ASK_AGENT_SCHEDULE_TIMEZONE` / `_UP` / `_DOWN` | The window, as for `PLATFORM_MODEL_SCHEDULE_*`; `_UP` and `_DOWN` are required while it is on | `America/New_York` / — / — |
| `ASK_RATE_LIMIT_PER_MIN` | Per-org cap on the three question routes (one shared bucket) | `30` |
| `ASK_AVAILABILITY_RATE_LIMIT_PER_MIN` | Per-user cap on `GET /ask-agent/availability` | `30` |
| `ASK_DRAFT_OUTCOME_RATE_LIMIT_PER_MIN` | Per-user cap on `POST /ask-agent/draft-outcome` | `20` |
| `ASK_DRAFT_OUTCOME_TIMEOUT_MS` | Timeout of the draft-outcome write to the quota service (a failed write gives the draft id back and answers 503 with `Retry-After: 5`) | `3000` |
| `BEDROCK_PROXY_MAX_IN_FLIGHT_PER_CALLER` | Most Bedrock proxy calls one caller service may hold open; past it 429 with `Retry-After: 1` | `16` |
| `ASK_MAX_OUTPUT_TOKENS` | Output-token cap per model step | `2048` |
| `ASK_AGENT_MAX_STEPS` | Model steps (tool-calling rounds) one agent turn may take (1-20) | `6` |
| `ASK_MAX_TURN_GENERATIONS` | Charged generations one agent turn may start | `2` |
| `ASK_HTTP_TIMEOUT_MS` | Timeout for an agent tool's downstream call (delegated generations get the AI budget plus a margin) | `30000` |
| `ASK_HTTP_MAX_RESPONSE_BYTES` | Largest response body accepted from a service the agent calls | `4194304` |
| `ASK_DOCS_DIR` | Grounding corpus location | `./docs` |

The Platform model (`PLATFORM_MODEL_*`, `AI_BEDROCK_PROFILES`), its schedule window and the AI request timeout come from `@pipeline-builder/ai-core`; service discovery, JWT and quota settings from the shared core packages.

## Development

Builds on `@pipeline-builder/ai-core`, `@pipeline-builder/api-core`, `@pipeline-builder/api-server` and `@pipeline-builder/pipeline-core`. Project files are generated by projen from `.projenrc.ts`.

```sh
pnpm build   # compile + lint + test
pnpm test    # run tests
pnpm start   # run the compiled service
```

## License

Apache-2.0
