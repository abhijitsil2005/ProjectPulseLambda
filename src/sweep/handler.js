// Agiteq ProjectPulse GitHub sync: sweep.
//
// Reads GitHub with the Agiteq ProjectPulse GitHub App and puts one message
// per pull request on the backfill queue, for the processor to write. It
// catches up on webhooks that never arrived, and fills in history for repos
// connected after their pull requests were made.
//
// It has no database access. It goes through every installation of the app
// and every repo each installation can see; the processor drops anything
// that no company has linked or connected. Its messages are the same as the
// ingest Lambda's, and the processor keeps only the newest version of each
// pull request, so a sweep never undoes a newer webhook.
//
// Event shapes (EventBridge schedule input, or a direct invoke):
//   { "windowHours": 2 }                      the hourly catch-up
//   { "windowDays": 90 }                      the daily deep pass
//   { "windowDays": 90, "installationId": 1, "repository": "owner/repo" }
//                                             one repo, e.g. just connected
const { appJwt, installationToken } = require('./appAuth');
const { makeRequest, listInstallations, listInstallationRepos, forEachPullUpdatedSince } = require('./github');
const { pullToMessage } = require('./messages');
const logger = require('../utils/logger');

const MAX_WINDOW_DAYS = 365;
const STOP_WHEN_MS_LEFT = 60_000;
const FULL_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;

let sqs = null;
async function defaultSendBatch(messages) {
  const { SQSClient, SendMessageBatchCommand } = require('@aws-sdk/client-sqs');
  sqs = sqs || new SQSClient({});
  const out = await sqs.send(new SendMessageBatchCommand({
    QueueUrl: process.env.BACKFILL_QUEUE_URL,
    Entries: messages.map((m, i) => ({ Id: String(i), MessageBody: JSON.stringify(m) })),
  }));
  if (out.Failed && out.Failed.length) {
    throw new Error(`${out.Failed.length} messages could not be queued`);
  }
}

function windowStart(event, now) {
  if (event.windowHours != null) {
    const h = Number(event.windowHours);
    if (!(h > 0 && h <= 24 * MAX_WINDOW_DAYS)) throw new Error('windowHours out of range');
    return new Date(now - h * 3600_000).toISOString();
  }
  const d = Number(event.windowDays ?? 1);
  if (!(d > 0 && d <= MAX_WINDOW_DAYS)) throw new Error('windowDays out of range');
  return new Date(now - d * 86400_000).toISOString();
}

/**
 * Runs one sweep. `deps` lets tests replace GitHub, the queue and the clock.
 * Returns counts for the log.
 */
async function runSweep(event = {}, context = {}, deps = {}) {
  const request = deps.request || makeRequest();
  const sendBatch = deps.sendBatch || defaultSendBatch;
  const getAppJwt = deps.appJwt || (() => appJwt());
  const getToken = deps.installationToken || (id => installationToken(id, { request }));
  const now = deps.now || Date.now();
  const timeLeft = () => (context.getRemainingTimeInMillis ? context.getRemainingTimeInMillis() : Infinity);

  const since = windowStart(event, now);
  const source = event.windowHours != null ? 'sweep' : 'backfill';
  const onlyRepo = event.repository ? String(event.repository) : null;
  if (onlyRepo && (!FULL_NAME_RE.test(onlyRepo) || !event.installationId)) {
    throw new Error('A single-repo run needs installationId and repository as owner/repo');
  }

  const stats = { installations: 0, repos: 0, pullRequests: 0, skippedInstallations: 0, failedRepos: 0, stoppedEarly: false };

  const installations = onlyRepo
    ? [{ id: Number(event.installationId) }]
    : await listInstallations(request, await getAppJwt());

  for (const inst of installations) {
    if (inst.suspended_at) { stats.skippedInstallations += 1; continue; }
    if (timeLeft() < STOP_WHEN_MS_LEFT) { stats.stoppedEarly = true; break; }
    stats.installations += 1;

    let token;
    try {
      token = await getToken(inst.id);
    } catch (err) {
      logger.warn('sweep_installation_token_failed', { installationId: inst.id, error: err.message });
      stats.skippedInstallations += 1;
      continue;
    }

    let repos = await listInstallationRepos(request, token);
    if (onlyRepo) repos = repos.filter(r => r.full_name.toLowerCase() === onlyRepo.toLowerCase());

    for (const repository of repos) {
      if (timeLeft() < STOP_WHEN_MS_LEFT) { stats.stoppedEarly = true; break; }
      stats.repos += 1;
      try {
        const n = await forEachPullUpdatedSince(request, token, repository.full_name, since, async prs => {
          const messages = prs.map(pr => pullToMessage(pr, { installationId: inst.id, repository, source }));
          for (let i = 0; i < messages.length; i += 10) {
            await sendBatch(messages.slice(i, i + 10));
          }
        });
        stats.pullRequests += n;
      } catch (err) {
        // One repo failing (removed mid-run, rate limit) doesn't stop the rest.
        stats.failedRepos += 1;
        logger.warn('sweep_repo_failed', { installationId: inst.id, repoId: repository.id, error: err.message, code: err.code });
      }
    }
    if (stats.stoppedEarly) break;
  }

  logger.info('sweep_finished', { since, source, ...stats });
  return stats;
}

exports.handler = (event, context) => runSweep(event || {}, context || {});
exports.runSweep = runSweep;
