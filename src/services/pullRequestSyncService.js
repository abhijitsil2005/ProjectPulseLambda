const { getConnection } = require('../repositories/githubConnectionRepository');
const { upsertPullRequests } = require('../repositories/pullRequestRepository');
const { createGithubClientForConnection } = require('./githubClient');
const { fetchPullRequests } = require('./pullRequestFetchService');
const { validateFilters } = require('../validators/filterValidator');
const logger = require('../utils/logger');

/**
 * End-to-end sync for one ProjectPulse project's linked GitHub repo: look up
 * stored credentials, pull matching PRs from GitHub, and upsert them into
 * the `prs` table.
 */
async function syncPullRequestsForProject({ projectId, githubOwner, githubRepo, filters }) {
  if (!projectId) {
    throw new Error('projectId is required');
  }

  const validatedFilters = validateFilters(filters);

  const connection = await getConnection(projectId, { owner: githubOwner, repo: githubRepo });
  if (!connection) {
    throw new Error(`No active GitHub connection found for project ${projectId}`);
  }

  const octokit = await createGithubClientForConnection(connection);

  logger.info('Starting PR sync', {
    projectId,
    owner: connection.github_owner,
    repo: connection.github_repo,
    filters: validatedFilters,
  });

  const records = await fetchPullRequests(
    octokit,
    connection.github_owner,
    connection.github_repo,
    validatedFilters
  );

  // May exceed records.length: prs allows duplicate pr_numbers per project,
  // and every matching row gets updated rather than merged into one.
  const rowsWritten = await upsertPullRequests(projectId, connection.id, records);

  logger.info('Finished PR sync', { projectId, fetched: records.length, rowsWritten });

  return { projectId, githubConnectionId: connection.id, fetched: records.length, rowsWritten };
}

module.exports = { syncPullRequestsForProject };
