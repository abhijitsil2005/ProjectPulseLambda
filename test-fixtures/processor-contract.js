// Copied from ProjectPulse-DBWriter-Lambda src/contract.js so these tests
// check every message the sweep builds against the processor's own rules.
// Keep it in step when the contract changes.
// The message contract between the producers (the ingest Lambda for GitHub
// webhooks, the sweep Lambda for the hourly catch-up and backfills) and this
// processor. docs/message-contract.md describes it in words.
//
// Producers send only the fields ProjectPulse stores, never a token and
// never GitHub's full payload. Everything here is checked before any
// database work, because the queue is the boundary between code that faces
// the internet and code that can write to the database.

const CONTRACT_VERSION = 1;
const TYPES = new Set(['pull_request', 'installation', 'installation_repositories']);
const SOURCES = new Set(['webhook', 'sweep', 'backfill']);
const INSTALLATION_ACTIONS = new Set(['created', 'deleted', 'suspend', 'unsuspend', 'new_permissions_accepted']);
const PR_STATES = new Set(['open', 'closed']);
const REVIEW_STATES = new Set(['approved', 'changes_requested', 'commented', 'dismissed']);

// GitHub's own limits: owner up to 39 characters, repo name up to 100.
const FULL_NAME_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?$/;

const MAX_TITLE = 1024;
const MAX_BODY = 65536;
const MAX_REF = 255;
const MAX_LIST = 100;

class InvalidMessageError extends Error {
  constructor(reason) {
    super(`Invalid message: ${reason}`);
    this.name = 'InvalidMessageError';
    this.reason = reason;
  }
}

function fail(reason) {
  throw new InvalidMessageError(reason);
}

function positiveInt(value, name) {
  if (!Number.isSafeInteger(value) || value <= 0) fail(`${name} must be a positive integer`);
  return value;
}

function optionalString(value, name, max) {
  if (value == null) return null;
  if (typeof value !== 'string') fail(`${name} must be a string`);
  return value.length > max ? value.slice(0, max) : value;
}

function optionalIso(value, name) {
  if (value == null) return null;
  if (typeof value !== 'string' || !ISO_RE.test(value)) fail(`${name} must be an ISO-8601 UTC time`);
  return value;
}

function requiredIso(value, name) {
  if (value == null) fail(`${name} is required`);
  return optionalIso(value, name);
}

function login(value, name) {
  if (value == null) return null;
  if (typeof value !== 'string' || !LOGIN_RE.test(value)) fail(`${name} must be a GitHub login`);
  return value;
}

function repository(value, name = 'repository') {
  if (!value || typeof value !== 'object') fail(`${name} is required`);
  positiveInt(value.id, `${name}.id`);
  if (typeof value.fullName !== 'string' || !FULL_NAME_RE.test(value.fullName)) {
    fail(`${name}.fullName must be owner/repo`);
  }
  return { id: value.id, fullName: value.fullName };
}

function stringList(value, name, check) {
  if (value == null) return [];
  if (!Array.isArray(value)) fail(`${name} must be a list`);
  return value.slice(0, MAX_LIST).map((item, i) => check(item, `${name}[${i}]`)).filter(Boolean);
}

function label(value, name) {
  if (typeof value !== 'string' || !value.length) fail(`${name} must be a label name`);
  return value.slice(0, 100);
}

function pullRequest(value) {
  if (!value || typeof value !== 'object') fail('pullRequest is required');
  const state = value.state;
  if (!PR_STATES.has(state)) fail('pullRequest.state must be open or closed');
  return {
    id: positiveInt(value.id, 'pullRequest.id'),
    number: positiveInt(value.number, 'pullRequest.number'),
    title: optionalString(value.title, 'pullRequest.title', MAX_TITLE),
    body: optionalString(value.body, 'pullRequest.body', MAX_BODY),
    state,
    draft: Boolean(value.draft),
    merged: Boolean(value.merged),
    createdAt: requiredIso(value.createdAt, 'pullRequest.createdAt'),
    updatedAt: requiredIso(value.updatedAt, 'pullRequest.updatedAt'),
    mergedAt: optionalIso(value.mergedAt, 'pullRequest.mergedAt'),
    closedAt: optionalIso(value.closedAt, 'pullRequest.closedAt'),
    headRef: optionalString(value.headRef, 'pullRequest.headRef', MAX_REF),
    baseRef: optionalString(value.baseRef, 'pullRequest.baseRef', MAX_REF),
    headSha: optionalString(value.headSha, 'pullRequest.headSha', 64),
    htmlUrl: htmlUrl(value.htmlUrl),
    author: login(value.author, 'pullRequest.author'),
    labels: stringList(value.labels, 'pullRequest.labels', label),
    requestedReviewers: stringList(value.requestedReviewers, 'pullRequest.requestedReviewers', login),
  };
}

// Only GitHub's own pull request pages are stored as links, so a crafted
// message can't put another site's link in front of a customer.
function htmlUrl(value) {
  if (value == null) return null;
  if (typeof value !== 'string' || !/^https:\/\/github\.com\/[^\s]+\/pull\/\d+$/.test(value)) {
    fail('pullRequest.htmlUrl must be a github.com pull request link');
  }
  return value;
}

function review(value) {
  if (value == null) return null;
  if (typeof value !== 'object') fail('review must be an object');
  const state = String(value.state || '').toLowerCase();
  if (!REVIEW_STATES.has(state)) fail('review.state is not a GitHub review state');
  return {
    reviewer: login(value.reviewer, 'review.reviewer'),
    state,
    submittedAt: optionalIso(value.submittedAt, 'review.submittedAt'),
  };
}

function repoList(value, name) {
  if (value == null) return [];
  if (!Array.isArray(value)) fail(`${name} must be a list`);
  return value.map((r, i) => repository(r, `${name}[${i}]`));
}

/**
 * Parses and checks one SQS message body. Returns a clean object holding
 * only known fields, or throws InvalidMessageError.
 */
function parseMessage(body) {
  let raw;
  try {
    raw = typeof body === 'string' ? JSON.parse(body) : body;
  } catch (_) {
    fail('body is not JSON');
  }
  if (!raw || typeof raw !== 'object') fail('body must be an object');
  if (raw.version !== CONTRACT_VERSION) fail(`version must be ${CONTRACT_VERSION}`);
  if (!TYPES.has(raw.type)) fail('type is not one this processor handles');
  if (!SOURCES.has(raw.source)) fail('source must be webhook, sweep or backfill');

  const base = {
    version: raw.version,
    type: raw.type,
    source: raw.source,
    deliveryId: optionalString(raw.deliveryId, 'deliveryId', 100),
    installationId: positiveInt(raw.installationId, 'installationId'),
  };

  if (raw.type === 'pull_request') {
    return {
      ...base,
      repository: repository(raw.repository),
      pullRequest: pullRequest(raw.pullRequest),
      review: review(raw.review),
    };
  }
  if (raw.type === 'installation') {
    if (!INSTALLATION_ACTIONS.has(raw.action)) fail('installation action is not one GitHub sends');
    return { ...base, action: raw.action };
  }
  return {
    ...base,
    added: repoList(raw.added, 'added'),
    removed: repoList(raw.removed, 'removed'),
  };
}

module.exports = { parseMessage, InvalidMessageError, CONTRACT_VERSION };
