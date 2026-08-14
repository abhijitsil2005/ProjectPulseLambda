const { syncPullRequestsForProject } = require('../services/pullRequestSyncService');
const { listAllActiveConnections } = require('../repositories/githubConnectionRepository');
const logger = require('../utils/logger');

function isoDate(date) {
  return date.toISOString().slice(0, 10);
}

// Default background-job filter when a scheduled run doesn't specify one:
// pick up anything updated since the last window.
function rollingWindowFilters(windowHours = 24) {
  const toDate = new Date();
  const fromDate = new Date(toDate.getTime() - windowHours * 60 * 60 * 1000);
  return { dateRangeField: 'updated', fromDate: isoDate(fromDate), toDate: isoDate(toDate) };
}

async function processSqsRecord(record) {
  const { projectId, githubOwner, githubRepo, filters } = JSON.parse(record.body);
  return syncPullRequestsForProject({ projectId, githubOwner, githubRepo, filters });
}

// Processes an SQS batch, reporting per-message failures so only the failed
// messages are retried/DLQ'd (requires ReportBatchItemFailures on the event
// source mapping — see serverless.yml).
async function handleSqsEvent(event) {
  const batchItemFailures = [];

  for (const record of event.Records) {
    try {
      await processSqsRecord(record);
    } catch (err) {
      logger.error('SQS record processing failed', { messageId: record.messageId, error: err.message });
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }

  return { batchItemFailures };
}

// Processes an EventBridge scheduled event (or a direct manual invoke with
// the same shape). `event.detail.projectId` targets a single project;
// omitting it syncs every active GitHub connection using a rolling window.
async function handleScheduledEvent(event) {
  const detail = event.detail || {};
  const filters = detail.filters || rollingWindowFilters(detail.windowHours);

  const connections = detail.projectId
    ? [{ project_id: detail.projectId, github_owner: detail.githubOwner, github_repo: detail.githubRepo }]
    : await listAllActiveConnections();

  const results = [];
  for (const connection of connections) {
    try {
      const result = await syncPullRequestsForProject({
        projectId: connection.project_id,
        githubOwner: connection.github_owner,
        githubRepo: connection.github_repo,
        filters,
      });
      results.push(result);
    } catch (err) {
      logger.error('Scheduled sync failed for connection', {
        projectId: connection.project_id,
        error: err.message,
      });
      results.push({ projectId: connection.project_id, error: err.message });
    }
  }

  return results;
}

exports.handler = async (event) => {
  if (event.Records) {
    return handleSqsEvent(event);
  }
  return handleScheduledEvent(event);
};
