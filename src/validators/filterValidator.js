const DATE_RANGE_FIELDS = ['created', 'updated', 'closed', 'merged'];
const STATUSES = ['open', 'closed', 'merged', 'draft'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.statusCode = 400;
  }
}

/**
 * Normalizes and validates the filter payload used by both the HTTP endpoint
 * and the background job event shape.
 *
 * Maps directly onto GitHub's search qualifiers:
 *   dateRangeField ("created" | "updated" | "closed" | "merged") selects which
 *   PR timestamp `fromDate`/`toDate` bound — this covers both the "updated
 *   from/to" date-range requirement and the "state: created/updated/closed/merged"
 *   requirement, since GitHub search exposes exactly these four date qualifiers.
 *
 *   `status` is an optional extra narrowing by current PR status
 *   (open/closed/merged/draft), independent of which date field was queried.
 */
function validateFilters(rawFilters = {}) {
  const filters = { ...rawFilters };
  const errors = [];

  const dateRangeField = filters.dateRangeField || 'updated';
  if (!DATE_RANGE_FIELDS.includes(dateRangeField)) {
    errors.push(`dateRangeField must be one of: ${DATE_RANGE_FIELDS.join(', ')}`);
  }

  if (!filters.fromDate || !DATE_RE.test(filters.fromDate)) {
    errors.push('fromDate is required and must be in YYYY-MM-DD format');
  }
  if (!filters.toDate || !DATE_RE.test(filters.toDate)) {
    errors.push('toDate is required and must be in YYYY-MM-DD format');
  }
  if (
    filters.fromDate &&
    filters.toDate &&
    DATE_RE.test(filters.fromDate) &&
    DATE_RE.test(filters.toDate) &&
    filters.fromDate > filters.toDate
  ) {
    errors.push('fromDate must not be after toDate');
  }

  let status;
  if (filters.status !== undefined && filters.status !== null && filters.status !== '') {
    status = String(filters.status).toLowerCase();
    if (!STATUSES.includes(status)) {
      errors.push(`status must be one of: ${STATUSES.join(', ')}`);
    }
  }

  if (errors.length > 0) {
    throw new ValidationError(errors.join('; '));
  }

  return {
    dateRangeField,
    fromDate: filters.fromDate,
    toDate: filters.toDate,
    status,
    searchText: filters.searchText ? String(filters.searchText).trim() : undefined,
    sourceBranch: filters.sourceBranch ? String(filters.sourceBranch).trim() : undefined,
    targetBranch: filters.targetBranch ? String(filters.targetBranch).trim() : undefined,
  };
}

module.exports = { validateFilters, ValidationError, DATE_RANGE_FIELDS, STATUSES };
