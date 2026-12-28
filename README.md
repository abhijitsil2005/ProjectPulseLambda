# ProjectPulseLambda

## GitHub sync sweep (src/sweep)

The sweep is one of three Lambdas in the Agiteq ProjectPulse GitHub sync:

```
GitHub ──webhook──▶ ingest Lambda ──▶ live queue ─┐
                                                  ├──▶ processor ──▶ ProjectPulse database
this sweep (hourly, daily) ──▶ backfill queue ────┘
```

It reads GitHub through the Agiteq ProjectPulse GitHub App and puts one
message per pull request on the backfill queue. The processor
(ProjectPulse-DBWriter-Lambda) is the only part that writes to the
database, and it keeps only the newest version of each pull request, so a
sweep never undoes a newer webhook.

- **Hourly:** pull requests changed in the last 2 hours, for every active
  installation and every repo it can see. Catches webhooks that never
  arrived.
- **Daily (07:00 UTC):** the last 90 days. Fills in history for repos
  connected since the day before.
- **One repo on demand:** invoke with
  `{"windowDays": 90, "installationId": 123, "repository": "owner/repo"}`.

It lists pull requests by update time (not the search API, which allows 30
calls a minute), stops at the window's start, stops a repo when fewer than
50 GitHub API calls are left for that installation, and stops the run a
minute before the Lambda's 15-minute limit. One failing repo doesn't stop
the others. The app's private key comes from Secrets Manager.

Deploy after the processor stack: see `serverless.yml`.

The older code under `src/handlers`, `src/controllers` and
`src/repositories` wrote to the database directly. It's kept for reference
but no longer deployed.


AWS Lambda background job (Node.js + Express) that syncs GitHub pull requests
into ProjectPulse's existing Postgres `prs` table, per project.

For a project's connected GitHub repo, it:

1. Looks up the project's stored GitHub token/owner/repo from `github_connections`.
2. Queries GitHub's Search API for pull requests matching the given filters.
3. Fetches full PR detail + timeline/activity events for each match.
4. Writes the results into `prs`, updating *every* non-deleted row matching
   `(project_id, pr_number)` — `prs` intentionally allows duplicate PR numbers
   per project, and sync deliberately keeps all of them in sync rather than
   merging them into one. A new row is only inserted when none exist yet.
   Requested reviewers are additively synced into `pr_reviewers`.

Sync only ever writes GitHub-owned columns. Manual workflow fields you already
use in ProjectPulse — `type`, `developer`, `dev_sprint`, `testing_sprint`,
`task`, `user_story`, `target_release`, `release_date`, `module_id`,
`additional_details` — are never touched. `title`/`description`/`raised_date`/
`merged_date` are reused as-is since GitHub already means exactly the same
thing by them.

## Schema

`prs` is scoped by `project_id` (not directly by tenant — a project belongs
to a company via `projects.company_id`). Migration
`src/db/migrations/001_github_sync.sql`:

- Adds `github_connections` (`project_id`, `github_owner`, `github_repo`,
  `github_token`) — one GitHub repo linked to one ProjectPulse project.
- Extends `prs` with `github_connection_id`, `gh_pr_id`, `repository`,
  `github_author`, `github_state`, `is_draft`, `is_merged`, `closed_date`,
  `source_branch`, `target_branch`, `github_url`, `commit_sha`, `labels`
  (jsonb), `activity_types` (jsonb), `github_updated_at`, `github_synced_at`.
- No new uniqueness constraint is added on `(project_id, pr_number)` —
  duplicate PR numbers per project are allowed by design, and sync updates
  every matching non-deleted row rather than merging them.

`status` is a free-text field per project, configured via each project's own
`pr_statuses` list — it's not a fixed GitHub enum. On sync, a PR's GitHub
state is mapped to a candidate name (`Draft` / `Open` / `Merged` / `Closed`,
priority in that order) and only written if the project has a `pr_statuses`
row whose name case-insensitively matches; otherwise the existing status is
left alone. `type` is never modified by sync.

`prs.updated_by`/`deleted_by` are FKs to `users(email)`, so sync-driven writes
leave them `NULL` rather than referencing a synthetic service-account user.

## How filtering maps to GitHub's Search API

GitHub's PR search supports exactly four date qualifiers — `created:`,
`updated:`, `closed:`, `merged:` — which is where the "PR state" filter
(created / updated / closed / merged) comes from: `dateRangeField` picks
**which** of those four timestamps `fromDate`/`toDate` bounds.

| Requirement | Request field(s) |
|---|---|
| Updated from / to (date range) | `fromDate`, `toDate` (`YYYY-MM-DD`) |
| PR state: created / updated / closed / merged | `dateRangeField` — selects which date field `fromDate`/`toDate` applies to |
| Extra narrowing by current status | `status`: `open` \| `closed` \| `merged` \| `draft` (optional, on top of the date filter) |
| Title/description contains text | `searchText` — searched against title + body |
| Source / target branch | `sourceBranch` (head), `targetBranch` (base) |

Example: "PRs merged between 2026-07-01 and 2026-07-31, source branch
`release/1.2`" → `dateRangeField=merged`, `fromDate=2026-07-01`,
`toDate=2026-07-31`, `sourceBranch=release/1.2`.

## Data fetched per PR → where it lands

| GitHub field | `prs` column |
|---|---|
| `id` | `gh_pr_id` |
| `number` | `pr_number` (upsert key, with `project_id`) |
| `title` | `title` |
| `body` | `description` |
| repository (`base.repo.full_name`) | `repository` |
| author (`user.login`) | `github_author` |
| `state` (open/closed) | `github_state` |
| `draft` | `is_draft` |
| merged (derived from `merged_at`) | `is_merged` |
| `created_at` | `raised_date` |
| `updated_at` | `github_updated_at` |
| `merged_at` | `merged_date` |
| `closed_at` | `closed_date` |
| source branch (`head.ref`) | `source_branch` |
| target branch (`base.ref`) | `target_branch` |
| `html_url` | `github_url` |
| `labels[].name` | `labels` (jsonb array) |
| `requested_reviewers[].login` | additive rows in `pr_reviewers` |
| head commit sha (`head.sha`) | `commit_sha` |
| timeline event types | `activity_types` (jsonb array, e.g. `opened`, `labeled`, `review_requested`, `merged`) |
| derived status candidate | `status`, only if a matching `pr_statuses` name exists for the project |

## Project structure

```
src/
  app.js                  Express app (routes + JSON body parsing)
  local.js                Local dev entrypoint (node src/local.js)
  config/env.js           Env var loading/validation
  db/pool.js              Postgres connection pool (reused across warm invokes, runtime app_user)
  db/migrate.js           Migration runner (uses PG_ADMIN_USER if set — DDL needs admin rights)
  db/migrations/          SQL schema
  handlers/
    httpHandler.js        Lambda entry for API Gateway (wraps Express via serverless-http)
    jobHandler.js         Lambda entry for SQS / EventBridge background triggers
  routes/, controllers/   HTTP sync endpoint
  services/
    githubClient.js           Octokit client factory
    pullRequestQueryBuilder.js Builds the GitHub search query string
    pullRequestFetchService.js Search + per-PR detail/timeline fetching
    pullRequestMapper.js       Maps GitHub API shape -> prs record shape + status candidate
    pullRequestSyncService.js  Orchestrates lookup -> fetch -> status resolution -> upsert
  repositories/
    githubConnectionRepository.js  Look up a project's GitHub connection
    prStatusRepository.js          Resolve a project's matching pr_statuses name
    pullRequestRepository.js       Upsert into prs + additive pr_reviewers sync
  validators/filterValidator.js  Filter validation/normalization
__tests__/                 Unit tests for the pure logic (query builder, mapper, validator)
serverless.yml              Deployment config (API Gateway + SQS/EventBridge triggers)
```

## Setup

```bash
npm install
cp .env.example .env   # fill in DB credentials (+ PG_ADMIN_USER/PG_ADMIN_PASSWORD if the
                        # runtime DB user lacks DDL rights, which is typical)
npm run migrate         # adds github_connections + GitHub columns on prs
```

Seed at least one row in `github_connections` for a project (owner/repo/token)
before syncing — that's what the job looks up by `projectId`.

## Running locally

```bash
npm start   # http://localhost:3000
```

```bash
curl -X POST http://localhost:3000/projects/<projectId>/pull-requests/sync \
  -H 'Content-Type: application/json' \
  -d '{
    "dateRangeField": "updated",
    "fromDate": "2026-07-01",
    "toDate": "2026-08-13",
    "status": "open",
    "searchText": "login",
    "sourceBranch": "feature/login",
    "targetBranch": "main"
  }'
```

If a project has more than one connected repo, disambiguate with
`"githubOwner"` / `"githubRepo"` in the request body.

## Background job event shapes

`src/handlers/jobHandler.js` handles two trigger types:

- **SQS** — one message per sync request:
  ```json
  { "projectId": "...", "githubOwner": "...", "githubRepo": "...", "filters": { "fromDate": "2026-08-01", "toDate": "2026-08-13" } }
  ```
  Failures are reported per-message via `batchItemFailures` (requires
  `functionResponseType: ReportBatchItemFailures` on the SQS event source
  mapping, already set in `serverless.yml`).

- **EventBridge scheduled event** — sweeps every active `github_connections`
  row using a rolling time window (default: last 24h, or `detail.windowHours`),
  or targets one project via `detail.projectId`.

## Deployment

Uses the [Serverless Framework](https://www.serverless.com/) (`serverless.yml`):

```bash
npx serverless deploy --stage prod
```

Set `DB_HOST`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`, etc. in the deploying
shell's environment (or wire them via SSM/Secrets Manager in `serverless.yml`).
If the DB is inside a VPC (typical for RDS), uncomment and fill in the `vpc`
block in `serverless.yml`. The SQS trigger and the schedule's `enabled` flag
are off by default — turn them on once a queue exists and connections are
seeded.

## Notes / things to revisit before production use

- `github_connections.github_token` is stored as plain text here for
  simplicity — encrypt at rest (pgcrypto, or move the token itself to Secrets
  Manager) to match however the rest of ProjectPulse handles tenant secrets.
- GitHub's Search API caps results at 1000 matches per query; very large
  date ranges on active repos may need to be chunked into smaller windows.
- `GITHUB_FETCH_CONCURRENCY` bounds concurrent per-PR detail/timeline calls
  to avoid GitHub's secondary rate limits — tune per repo size.
- Rows are matched by `(project_id, pr_number)`; if that pair is ambiguous
  (duplicate rows) every match gets updated. If a project ever needs more
  than one linked GitHub repo, PR numbers must not collide across those
  repos — not enforced today.

## Agiteq ProjectPulse GitHub App

A connection can read GitHub through the Agiteq ProjectPulse GitHub App
instead of a stored personal access token. The ProjectPulse app links each
installation to one company only after it verifies the installing GitHub
user (see `routes/githubAppRoutes.js` there), and marks the connected repos
it covers in `repos.installation_id`. This service only reads that link:

- A connection whose repo has a live (not removed or suspended) installation
  uses a one-hour installation token, cached until 5 minutes before expiry.
- Any other connection keeps using its `github_token`, exactly as before.
- Before the ProjectPulse migration (`db/add-github-app.sql`) has run, the
  installation lookup is skipped, so either deploy order is safe.

Set `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY` (keep the key in Secrets
Manager) and run `002_github_app_installations.sql`, which lets
`github_token` be empty for connections made through the app.
