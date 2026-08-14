const { Octokit } = require('@octokit/rest');
const env = require('../config/env');

function createGithubClient(token) {
  return new Octokit({
    auth: token,
    baseUrl: env.github.baseUrl,
  });
}

module.exports = { createGithubClient };
