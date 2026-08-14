-- Adds GitHub PR sync support on top of ProjectPulse's existing `prs` table.
-- Run with a role that has DDL rights on the `public` schema (the app's
-- runtime role typically does not) — see PG_ADMIN_USER/PG_ADMIN_PASSWORD.

-- One GitHub repo linked to one ProjectPulse project.
CREATE TABLE IF NOT EXISTS github_connections (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id    UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  github_owner  VARCHAR(255) NOT NULL,
  github_repo   VARCHAR(255) NOT NULL,
  github_token  TEXT NOT NULL,
  is_active     BOOLEAN NOT NULL DEFAULT true,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (project_id, github_owner, github_repo)
);

CREATE INDEX IF NOT EXISTS idx_github_connections_project_id ON github_connections (project_id);

-- GitHub-sourced metadata on `prs`. Existing manual/workflow columns (type,
-- developer, dev_sprint, testing_sprint, task, user_story, target_release,
-- release_date, module_id, additional_details) are never written by sync.
-- `title`/`description`/`raised_date`/`merged_date` are reused as-is since
-- they already mean exactly what GitHub provides. `status` is only updated
-- when a pr_statuses row exists for the project whose name case-insensitively
-- matches the derived GitHub status (Draft/Open/Merged/Closed); otherwise the
-- existing manually-set status is left alone.
ALTER TABLE prs
  ADD COLUMN IF NOT EXISTS github_connection_id UUID REFERENCES github_connections(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS gh_pr_id            BIGINT,
  ADD COLUMN IF NOT EXISTS repository          VARCHAR(510),
  ADD COLUMN IF NOT EXISTS github_author       VARCHAR(255),
  ADD COLUMN IF NOT EXISTS github_state        VARCHAR(20),
  ADD COLUMN IF NOT EXISTS is_draft            BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_merged           BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS closed_date         DATE,
  ADD COLUMN IF NOT EXISTS source_branch       VARCHAR(255),
  ADD COLUMN IF NOT EXISTS target_branch       VARCHAR(255),
  ADD COLUMN IF NOT EXISTS github_url          TEXT,
  ADD COLUMN IF NOT EXISTS commit_sha          VARCHAR(64),
  ADD COLUMN IF NOT EXISTS labels              JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS activity_types      JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS github_updated_at   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS github_synced_at    TIMESTAMPTZ;

-- No uniqueness added on (project_id, pr_number): prs intentionally allows
-- multiple rows sharing a PR number per project, and sync is expected to
-- update every matching row rather than merge them into one. An existing
-- non-unique index on (project_id, pr_number) already covers the lookup.

CREATE INDEX IF NOT EXISTS idx_prs_gh_pr_id ON prs (github_connection_id, gh_pr_id);
CREATE INDEX IF NOT EXISTS idx_prs_github_state ON prs (project_id, github_state);
