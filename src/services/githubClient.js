const { Octokit } = require('@octokit/rest');
const env = require('../config/env');
const { isAppConfigured, getInstallationToken } = require('./githubAppAuth');

function createGithubClient(token) {
  return new Octokit({
    auth: token,
    baseUrl: env.github.baseUrl,
  });
}

/**
 * Builds a client for one connection. A connection whose repo was linked
 * through the Agiteq ProjectPulse GitHub App (connection.installation_id)
 * reads through a short-lived installation token; any other connection keeps
 * using its stored personal access token, exactly as before.
 */
async function createGithubClientForConnection(connection, { getToken = getInstallationToken } = {}) {
  if (connection.installation_id && isAppConfigured()) {
    return createGithubClient(await getToken(connection.installation_id));
  }
  if (connection.github_token) {
    return createGithubClient(connection.github_token);
  }
  if (connection.installation_id) {
    throw new Error(
      `Connection ${connection.id} uses the GitHub App, but GITHUB_APP_ID / GITHUB_APP_PRIVATE_KEY aren't set on this sync service`
    );
  }
  throw new Error(`Connection ${connection.id} has neither a GitHub token nor a GitHub App installation`);
}

module.exports = { createGithubClient, createGithubClientForConnection };
