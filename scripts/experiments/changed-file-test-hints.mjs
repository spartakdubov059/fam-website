import { isTest, searchRelated } from './test-link-search.mjs';

// Explicit source paths from a reviewed change, never inferred from user data.
export function changedFileTestHints(index, files, query = '') {
  if (!Array.isArray(files) || files.length < 1 || files.length > 2 ||
      new Set(files).size !== files.length || files.some(path =>
        typeof path !== 'string' || path.length > 300 || isTest(path) || !index.files.has(path)) ||
      typeof query !== 'string' || query.length > 500) throw Error('invalid_changed_files');
  const results = files.map(file => {
    const found = searchRelated(index, file, query, 2);
    return {
      file,
      suggestions: found.suggestions,
      static_links: found.static_links.map(({path, kind, via}) => ({path, kind, via})),
      unconfirmed_tests: found.unmatched_tests,
    };
  });
  // This inventory is shared by the snapshot, not evidence for any one file.
  const unresolved = searchRelated(index, files[0], query, 2).unresolved_references;
  return { advisory: true, coverage_verified: false, results, unresolved_references: unresolved };
}
