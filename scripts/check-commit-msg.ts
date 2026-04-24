#!/usr/bin/env bun
/**
 * scripts/check-commit-msg.ts
 *
 * Validates that commit messages follow Conventional Commits spec.
 * Called by the commit-msg git hook.
 *
 * Valid examples:
 *   feat: add gemini adapter
 *   fix(pool): handle circuit breaker reset race condition
 *   chore(deps): bump hono to 4.6.1
 *   docs: update ADR-002 with routing decision
 *
 * MNC practice: Conventional commits enable automated changelogs,
 * semantic-release, and make git history readable as documentation.
 */

const COMMIT_TYPES = [
  "feat",     // new feature
  "fix",      // bug fix
  "chore",    // maintenance, deps, build
  "docs",     // documentation only
  "style",    // formatting, no logic change
  "refactor", // restructure without feature/fix
  "test",     // add or update tests
  "perf",     // performance improvement
  "ci",       // CI/CD changes
  "revert",   // revert a previous commit
] as const;

const PATTERN = new RegExp(
  `^(${COMMIT_TYPES.join("|")})(\\([a-z0-9-]+\\))?: .{1,100}$`,
);

export {};

const msgFile = process.argv[2];
if (!msgFile) {
  console.error("No commit message file provided");
  process.exit(1);
}

const msg = (await Bun.file(msgFile).text()).trim();
const firstLine = msg.split("\n")[0] ?? "";

// Allow merge commits and WIP (for local dev only)
if (firstLine.startsWith("Merge ") || firstLine.startsWith("WIP")) {
  process.exit(0);
}

if (!PATTERN.test(firstLine)) {
  console.error(`
X  Commit message rejected.

    Expected format: <type>(<scope>): <description>
    Example:         feat(router): add least-load strategy

    Allowed types: ${COMMIT_TYPES.join(", ")}

    Your message: "${firstLine}"
`);
  process.exit(1);
}

console.log("Commit message is valid");
process.exit(0);
