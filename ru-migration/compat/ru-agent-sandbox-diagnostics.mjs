// Only fixed suite identifiers may leave the sandbox. Never forward test output.
export const RU_SANDBOX_TESTS = Object.freeze([
  'ru-migration/app/backend/test/hero-carousel.test.mjs',
  'ru-migration/app/backend/test/navigation-ui.test.mjs',
  'ru-migration/app/backend/test/messages-ui.test.mjs',
  'ru-migration/app/backend/test/notifications-ui.test.mjs',
]);

export function sanitizeRuSandboxSuites(value) {
  if (!Array.isArray(value)) return [];
  return RU_SANDBOX_TESTS.filter(path => value.includes(path));
}

export function failedRuSandboxSuites(output) {
  if (typeof output !== 'string' || output.length > 2 * 1024 * 1024) return [];
  // Node's TAP reporter emits a location in the failing test's diagnostic block.
  // Ignore arbitrary messages, stacks and paths outside the fixed workspace.
  const found = [];
  for (const block of output.split(/^not ok \d+.*$/m).slice(1)) {
    const location = /^  location: '(?:file:\/\/)?\/workspace\/([^'\n]+):\d+:\d+'$/m.exec(block.split(/^  \.\.\.$/m)[0]);
    if (location) found.push(location[1]);
  }
  return sanitizeRuSandboxSuites(found);
}
