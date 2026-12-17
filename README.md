# @terradium/n8n-nodes-terradium

An [n8n](https://n8n.io) community node for [Terradium](https://terradium.io): track how AI engines
answer questions about your brand, write articles aimed at the gaps, publish them, and manage plans
and the pay as you go wallet, all from n8n workflows.

The package has three nodes and one credential:

| Name | What it does |
| --- | --- |
| **Terradium** | Calls Terradium tools: projects, visibility, content, plans, wallet, or any tool by name |
| **Terradium Trigger** | Starts a workflow from a signed Terradium webhook (article generated, published, failed, visibility run completed, plan activated, wallet events). Set up manually; automatic subscribe is not available yet |
| **Terradium Poll Trigger** | Starts a workflow by polling, for when webhooks are not an option |
| **Terradium API** credential | Your `td_mcp_` agent key |

It has no runtime dependencies. It talks to the same agent REST API that Terradium documents at
[terradium.io/setup/rest.md](https://terradium.io/setup/rest.md).

## Install

In n8n: **Settings, Community Nodes, Install**, then enter `@terradium/n8n-nodes-terradium`.

For a self-hosted n8n from the command line:

```sh
cd ~/.n8n/nodes
npm install @terradium/n8n-nodes-terradium
```

Restart n8n afterwards. See the n8n guide to
[installing community nodes](https://docs.n8n.io/integrations/community-nodes/installation/).

## Credentials

1. In the Terradium dashboard, open **Agents** and create a key. It starts with `td_mcp_`.
   A key can reach every project on the account, or be locked to one project.
2. In n8n, create a **Terradium API** credential and paste the key into **API Key**.
3. Leave **Base URL** at `https://api.terradium.io` unless you use a staging or self-hosted API.
4. **Webhook Signing Secret** is optional. Fill it in only for a **Terradium Trigger** with manual
   setup; see [Manual setup](#manual-setup-works-today).

n8n tests the credential with `GET /api/v1/agent/tools`, which is free. A missing, invalid or
revoked key fails with "Terradium rejected the API key". The key is sent only as an
`Authorization: Bearer` header; the node never logs it or puts it in its output.

## Operations

Every operation calls `POST /api/v1/agent/tools/{tool}` with the fields as JSON arguments. Paid
operations are marked; see the next section before you turn their dry run off.

| Resource | Operation | Tool | Paid |
| --- | --- | --- | --- |
| Project | Get Many | `list_projects` | |
| Project | Get Account | `get_account` | |
| Visibility | List Tracked Questions | `list_prompts` | |
| Visibility | Run Sample | `run_sample` | yes, per AI answer |
| Content | List Generations | `list_sessions` | |
| Content | List Posts | `list_posts` | |
| Content | Get Post | `get_post` | |
| Content | Generate Draft | `generate_draft` | yes, one article |
| Content | Generate for Gap | `generate_for_gap` | yes, one article |
| Content | Publish Now | `publish_now` | no, but the article goes public |
| Plan | Get Many | `list_plans` | |
| Plan | List Items | `list_plan_items` | |
| Plan | Set Status | `set_plan_status` | no, but an active plan writes and charges on its dates |
| Plan | Start Keyword Research | `start_keyword_job` | yes, one keyword job |
| Plan | Get Keyword Research | `get_keyword_job` | |
| Plan | Create Plan From Keyword Research | `plan_from_keyword_job` | yes, plan headlines |
| Plan | Generate Item | `generate_plan_item` | yes, one article |
| Wallet | Get | `get_wallet` | |
| Wallet | Get Prices | `get_prices` | |
| Wallet | List Usage | `list_usage` | |
| Tool | Call Any Tool | any tool on the REST allowlist | depends on the tool |

**Project.** Project operations have a **Project** picker filled from `list_projects`. Leave it on
**Key Default** when the key is locked to one project, or when the account has one project. With
an account wide key and several projects, Terradium answers `project_required` until you pick one.

**Lists.** List operations output one item per row. Turn **Split Into Items** off to get the whole
response as one item, including paging fields such as `next_before`. When split, scalar fields of
the response are copied onto each row with a leading underscore (for example `_next_before`).

**Call Any Tool** lists the tools your key can call (from `GET /api/v1/agent/tools`) and sends the
JSON you give it. Use it for tools this node has no form for, such as `create_prompts` or
`set_publishing`.

**Not included.** `get_overview`, `list_actions` and `list_gaps` exist over MCP but are not on the
agent REST allowlist yet, so a REST call returns 404. Once they are added there, **Call Any Tool**
reaches them without a new node version.

### Errors

Terradium's coded errors come back as readable n8n errors that keep Terradium's own message and
hint:

| Code | Message in n8n |
| --- | --- |
| 401 | Terradium rejected the API key (missing, invalid or revoked) |
| `project_required` | Choose a project: this key reaches more than one Terradium project |
| `project_not_allowed` | This Terradium key cannot reach that project |
| `insufficient_balance` | Not enough balance in the Terradium wallet, with price, balance and the top up link |
| `spend_cap_reached` | The account's monthly spend cap is reached |
| `key_spend_limit_reached` | This key's monthly spend limit is reached |
| `idempotency_key_reused` | This idempotency key was already used for a different call |

With **Settings, On Error, Continue** the error becomes an output item with `error`,
`error_code`, `error_hint` and, for `insufficient_balance`, `topup_url`, so a workflow can branch
on it.

## Pay as you go: dry run and idempotency

Terradium charges the account wallet for paid steps. To keep a half built workflow from spending:

- **Dry Run (Price Check Only)** is on by default for every paid operation. It sends
  `dryRun: true`; Terradium returns the price and whether the balance, the monthly spend cap and the
  key's limit allow the call. Nothing is charged or created. The output carries `dry_run: true`,
  `dry_run_allowed`, `dry_run_price_usd`, `dry_run_balance_usd`, `dry_run_would_consume`,
  `dry_run_error_code` and, when the balance is short, `dry_run_topup_url`.
- Turn the dry run **off** to run the paid step. The output then has the billing block as flat
  fields next to the result: `billing_charged`, `billing_price_usd`, `billing_balance_after_usd`,
  `billing_usage_id` and `billing_replayed`.
- Every real paid call sends an **Idempotency-Key** header. By default it is
  `n8n:<execution id>:<item index>:<tool>`, so **Retry On Fail** inside one execution, or a network
  retry, replays the first charge (`billing_replayed: true`) instead of paying again. A new execution
  gets a new key and is charged again. Set **Idempotency Key** yourself (8 to 128 characters) to make
  the key span executions, for example one key per week. Terradium remembers a key for 24 hours and
  refuses it for different arguments (`idempotency_key_reused`).

A common pattern is a dry run, an **IF** on `dry_run_allowed`, then the same operation with the dry
run off. `examples/weekly-gap-article.json` does exactly that.

## Trigger setup

The **Terradium Trigger** receives Terradium's account webhooks. Events:
`content.generated`, `content.published`, `content.failed`, `visibility.run.completed`,
`plan.activated`, `wallet.low_balance`, `wallet.topped_up`.

Every delivery is checked before the workflow runs:

- the Standard Webhooks signature (`webhook-id`, `webhook-timestamp`, `webhook-signature` of the
  form `v1,<base64>`, HMAC SHA-256 over `id.timestamp.body` with the base64 decoded `whsec_`
  secret), compared in constant time with Node's built in `crypto`;
- the timestamp, which must be within 5 minutes (configurable under **Options**);
- the `webhook-id`, so a redelivered event starts the workflow only once.

A bad signature or a stale timestamp gets HTTP 401 and does not start the workflow. The output item
is `{ webhook_id, type, timestamp, data }`; for article events `data` carries `sessionId`,
`projectId`, `title` and `url`.

### Manual setup (works today)

1. Add the **Terradium Trigger**, leave **Setup** on **Manual (Signing Secret in the Credential)**
   and pick the events.
2. Copy the node's **Production URL**.
3. In Terradium open **Agents, Webhooks**, add an endpoint with that URL and the same events. The
   URL must be public and use https.
4. Terradium shows the signing secret (`whsec_...`) once. Paste it into the **Webhook Signing
   Secret** field of the node's **Terradium API** credential.
5. Activate the workflow. **Send test** in Terradium delivers a `webhook.test` event, which starts
   the workflow unless **Options, Include Test Events** is off.

Each endpoint has its own signing secret, and each trigger has its own URL, so each Terradium
Trigger needs its own endpoint. Give each trigger its own **Terradium API** credential (the same API
key, a different Webhook Signing Secret). A trigger whose credential has no secret, or the wrong
one, answers every delivery with HTTP 401 and does not start.

**Triggers added before 0.1.3** are node version 1 and keep their own **Signing Secret** field.
They work unchanged: when that field is set, it is used. If it is empty, the node falls back to the
credential's Webhook Signing Secret. To move one to the credential, add a new Terradium Trigger
(version 1.1), which has no node field, and copy the events and options across.

### Automatic setup (not available yet)

Automatic subscribe is not available yet. Use manual setup; the **Automatic** option stays in the
node, marked as not available, so workflows will not need changing when it is.

When it is available, **Automatic** will create the Terradium endpoint with your API key when the
workflow is activated, store its id and signing secret in the workflow's static data, and delete it
when the workflow is deactivated, using `GET`, `POST` and `DELETE /api/v1/agent/webhooks`. No new
node version will be needed.

### Polling instead of webhooks

The **Terradium Poll Trigger** needs no public URL. Pick an event:

- **Article Generation Finished**: a generation reached completed, failed or cancelled
  (`list_sessions`);
- **Post Published**: a new article is live (`list_posts`);
- **Usage Recorded**: a paid action was charged or refunded (`list_usage`, with a `since` cursor).

The first poll after activation records what already exists and emits nothing, so history is not
replayed. A manual test shows the newest row.

## Example workflows

Import these from `examples/` with **Workflows, Import from File**, then pick your credential:

- `weekly-gap-article.json`: every Monday, take a tracked question, price an article for it, and
  write it only if the balance covers it.
- `publish-when-generated.json`: when Terradium finishes an article, find its `contentId` and
  publish it.

Other ideas:

- On `wallet.low_balance` (`data.balanceMicros`, `data.thresholdMicros`), post a Slack message
  linking to the billing page.
- On `visibility.run.completed`, run **Generate for Gap** with the dry run on, and send the price to a
  person for approval before a second node runs it for real.
- Weekly, run **List Usage** with **Since** set to seven days ago and email the spend.

## Development

Use Node.js 24 (`.nvmrc`): `@n8n/node-cli` pulls in `isolated-vm`, which needs it. Install
scripts are not needed, so skip them:

```sh
npm ci --ignore-scripts
npm run build       # tsc, then copy icons and codex files to dist
npm run lint        # n8n-node lint (n8n's own strict rules), plus package checks
npm test            # vitest, mocked HTTP
npm run typecheck
```

`lint` runs `n8n-node lint` from `@n8n/node-cli` with n8n's default, strict ESLint config (the one
n8n checks for verification and n8n Cloud; `eslint.config.mjs` must stay unmodified), then
`scripts/check-package.mjs`, which enforces zero runtime dependencies, n8n-workflow as the only
peer, no environment or filesystem access and no imports beyond `n8n-workflow`, `crypto` and
relative files. `npx @n8n/scan-community-package @terradium/n8n-nodes-terradium` checks a published
version the same way n8n does.

## Releasing

Releases are published from GitHub Actions with npm provenance, never from a laptop. n8n only
verifies community nodes published this way.

1. Bump `version` in `package.json` and `package-lock.json` (`npm version patch --no-git-tag-version`),
   and merge that change to `main`.
2. In **Actions, Publish to npm, Run workflow**, run it once with **Dry run** checked, then again
   with it unchecked.

The workflow authenticates to npm through Trusted Publishing (OIDC), so the repository holds no npm
token.

## License

[MIT](LICENSE.md)
