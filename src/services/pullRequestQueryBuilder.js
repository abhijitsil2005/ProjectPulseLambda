/**
 * Builds a GitHub Search API query string (used against
 * GET /search/issues, restricted to `is:pr`) from a validated filter object.
 */
function buildSearchQuery({ owner, repo, filters }) {
  const parts = [`repo:${owner}/${repo}`, 'is:pr'];

  parts.push(`${filters.dateRangeField}:${filters.fromDate}..${filters.toDate}`);

  if (filters.status === 'draft') {
    parts.push('draft:true');
  } else if (filters.status) {
    parts.push(`is:${filters.status}`);
  }

  if (filters.sourceBranch) {
    parts.push(`head:${filters.sourceBranch}`);
  }

  if (filters.targetBranch) {
    parts.push(`base:${filters.targetBranch}`);
  }

  if (filters.searchText) {
    const needsQuotes = /\s/.test(filters.searchText);
    const term = needsQuotes ? `"${filters.searchText.replace(/"/g, '\\"')}"` : filters.searchText;
    parts.push(`${term} in:title,body`);
  }

  return parts.join(' ');
}

module.exports = { buildSearchQuery };
