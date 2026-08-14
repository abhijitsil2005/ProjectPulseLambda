const { buildSearchQuery } = require('./pullRequestQueryBuilder');
const { mapPullRequestToRecord } = require('./pullRequestMapper');
const { mapWithConcurrency } = require('../utils/concurrency');
const env = require('../config/env');
const logger = require('../utils/logger');

// GitHub's Search API only returns the first 1000 matches for a query.
const SEARCH_RESULT_CAP = 1000;

async function searchPullRequestNumbers(octokit, owner, repo, filters) {
  const q = buildSearchQuery({ owner, repo, filters });
  logger.debug('Searching GitHub pull requests', { q });

  const items = await octokit.paginate(octokit.rest.search.issuesAndPullRequests, {
    q,
    per_page: 100,
  });

  return items.slice(0, SEARCH_RESULT_CAP).map((item) => item.number);
}

async function fetchActivityTypes(octokit, owner, repo, number) {
  const events = await octokit.paginate(octokit.rest.issues.listEventsForTimeline, {
    owner,
    repo,
    issue_number: number,
    per_page: 100,
  });
  return [...new Set(events.map((event) => event.event))];
}

async function fetchPullRequestDetail(octokit, owner, repo, number) {
  const [{ data: pr }, activityTypes] = await Promise.all([
    octokit.rest.pulls.get({ owner, repo, pull_number: number }),
    fetchActivityTypes(octokit, owner, repo, number),
  ]);
  return mapPullRequestToRecord(pr, activityTypes);
}

/**
 * Searches for pull requests matching `filters`, then fetches full detail +
 * activity/timeline events for each match. Returns mapped records ready for
 * upsert into Postgres.
 */
async function fetchPullRequests(octokit, owner, repo, filters) {
  const numbers = await searchPullRequestNumbers(octokit, owner, repo, filters);
  logger.info('GitHub search matched pull requests', { owner, repo, count: numbers.length });

  return mapWithConcurrency(numbers, env.github.fetchConcurrency, (number) =>
    fetchPullRequestDetail(octokit, owner, repo, number)
  );
}

module.exports = { fetchPullRequests };
