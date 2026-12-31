// Agiteq ProjectPulse Jira sync: sweep.
//
// Started by the ingest Lambda when the Agiteq ProjectPulse Jira app's
// scheduled triggers call it: hourly (issues changed in the last 2 hours,
// to catch events that never arrived) and daily (the last 90 days, which
// also fills in history for Jira projects linked since yesterday).
//
// It searches one Jira site with the short-lived app token Forge sent with
// that call, and queues one jira_issue message per issue on the backfill
// queue. It never stores or logs the token, and has no database access: the
// processor drops issues from Jira projects nobody linked, and keeps only
// the newest version of each issue.
//
// Event (an asynchronous invoke from the ingest Lambda):
//   { "mode": "jira", "installationId": "ari:cloud:ecosystem::installation/...",
//     "cloudId": "...", "apiBaseUrl": "https://api.atlassian.com/ex/jira/...",
//     "token": "...", "windowHours": 2 }        or "windowDays": 90
const logger = require('../utils/logger');

const FIELDS = ['summary', 'issuetype', 'status', 'parent', 'updated'];
const PAGE_SIZE = 100;
const MAX_ISSUES = 20000;
const STOP_WHEN_MS_LEFT = 60_000;
const INSTALLATION_RE = /^ari:cloud:ecosystem::installation\/[0-9a-f-]{36}$/;
const CLOUD_ID_RE = /^[0-9a-f-]{36}$/;

let sqs = null;
async function defaultSendBatch(messages) {
  const { SQSClient, SendMessageBatchCommand } = require('@aws-sdk/client-sqs');
  sqs = sqs || new SQSClient({});
  const out = await sqs.send(new SendMessageBatchCommand({
    QueueUrl: process.env.BACKFILL_QUEUE_URL,
    Entries: messages.map((m, i) => ({ Id: String(i), MessageBody: JSON.stringify(m) })),
  }));
  if (out.Failed && out.Failed.length) throw new Error(`${out.Failed.length} messages could not be queued`);
}

// Only Atlassian's own API hosts, as the ingest Lambda checks too.
function safeApiBase(value) {
  let url;
  try { url = new URL(String(value)); } catch (_) { return null; }
  const host = url.hostname.toLowerCase();
  const atlassian = host === 'api.atlassian.com' || host.endsWith('.atlassian.com') || host.endsWith('.atlassian.net');
  if (url.protocol !== 'https:' || !atlassian || url.username || url.password || url.port) return null;
  return url.toString().replace(/\/+$/, '');
}

function jqlFor(event) {
  if (event.windowHours != null) {
    const h = Math.floor(Number(event.windowHours));
    if (!(h > 0 && h <= 48)) throw new Error('windowHours out of range');
    return { jql: `updated >= "-${h}h" ORDER BY updated ASC`, source: 'sweep' };
  }
  const d = Math.floor(Number(event.windowDays ?? 1));
  if (!(d > 0 && d <= 365)) throw new Error('windowDays out of range');
  return { jql: `updated >= "-${d}d" ORDER BY updated ASC`, source: 'backfill' };
}

function isoTime(value) {
  const t = new Date(value);
  return Number.isNaN(t.getTime()) ? null : t.toISOString();
}

// Same message the ingest Lambda makes from an issue event.
function issueToMessage(issue, { installationId, cloudId, source }) {
  const f = issue.fields || {};
  return {
    version: 1,
    type: 'jira_issue',
    source,
    deliveryId: null,
    installationId,
    cloudId,
    issue: {
      id: String(issue.id),
      key: String(issue.key),
      summary: f.summary ?? null,
      issueType: f.issuetype?.name ?? null,
      statusName: f.status?.name ?? null,
      statusCategory: f.status?.statusCategory?.key ?? null,
      parentKey: f.parent?.key ?? null,
      updatedAt: isoTime(f.updated),
      deleted: false,
    },
  };
}

async function defaultSearch({ apiBaseUrl, token, jql, nextPageToken }) {
  const res = await fetch(`${apiBaseUrl}/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ jql, fields: FIELDS, maxResults: PAGE_SIZE, ...(nextPageToken ? { nextPageToken } : {}) }),
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 429) {
    const err = new Error('Jira rate limit');
    err.code = 'rate_limited';
    throw err;
  }
  if (!res.ok) throw new Error(`Jira search answered ${res.status}`);
  return res.json();
}

async function runJiraSweep(event = {}, context = {}, deps = {}) {
  const search = deps.search || defaultSearch;
  const sendBatch = deps.sendBatch || defaultSendBatch;
  const timeLeft = () => (context.getRemainingTimeInMillis ? context.getRemainingTimeInMillis() : Infinity);

  if (!INSTALLATION_RE.test(String(event.installationId || ''))) throw new Error('installationId is missing');
  if (!CLOUD_ID_RE.test(String(event.cloudId || ''))) throw new Error('cloudId is missing');
  const apiBaseUrl = safeApiBase(event.apiBaseUrl);
  if (!apiBaseUrl) throw new Error('apiBaseUrl is not an Atlassian API address');
  if (!event.token) throw new Error('token is missing');
  const { jql, source } = jqlFor(event);
  const base = { installationId: event.installationId, cloudId: event.cloudId, source };

  const stats = { issues: 0, pages: 0, stoppedEarly: false };
  let nextPageToken = null;
  do {
    if (timeLeft() < STOP_WHEN_MS_LEFT || stats.issues >= MAX_ISSUES) { stats.stoppedEarly = true; break; }
    const page = await search({ apiBaseUrl, token: event.token, jql, nextPageToken });
    stats.pages += 1;
    const messages = (page.issues || []).filter(i => i && i.id && i.key).map(i => issueToMessage(i, base));
    for (let i = 0; i < messages.length; i += 10) await sendBatch(messages.slice(i, i + 10));
    stats.issues += messages.length;
    nextPageToken = page.isLast === false || (page.nextPageToken && page.isLast !== true) ? page.nextPageToken : null;
  } while (nextPageToken);

  logger.info('jira_sweep_finished', { installationId: event.installationId, source, ...stats });
  return stats;
}

exports.handler = (event, context) => runJiraSweep(event || {}, context || {});
exports.runJiraSweep = runJiraSweep;
exports._internals = { jqlFor, issueToMessage, safeApiBase };
