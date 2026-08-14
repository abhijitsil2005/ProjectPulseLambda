const { syncPullRequestsForProject } = require('../services/pullRequestSyncService');
const { ValidationError } = require('../validators/filterValidator');
const logger = require('../utils/logger');

async function syncPullRequests(req, res) {
  const { projectId } = req.params;
  const { githubOwner, githubRepo, ...filters } = req.body || {};

  try {
    const result = await syncPullRequestsForProject({ projectId, githubOwner, githubRepo, filters });
    res.status(200).json(result);
  } catch (err) {
    if (err instanceof ValidationError) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    logger.error('PR sync failed', { projectId, error: err.message });
    res.status(500).json({ error: 'Failed to sync pull requests', details: err.message });
  }
}

module.exports = { syncPullRequests };
