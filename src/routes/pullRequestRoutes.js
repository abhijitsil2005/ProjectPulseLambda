const express = require('express');
const { syncPullRequests } = require('../controllers/pullRequestController');

const router = express.Router();

// POST /projects/:projectId/pull-requests/sync
// Body: { githubOwner?, githubRepo?, dateRangeField?, fromDate, toDate, status?, searchText?, sourceBranch?, targetBranch? }
router.post('/projects/:projectId/pull-requests/sync', syncPullRequests);

module.exports = router;
