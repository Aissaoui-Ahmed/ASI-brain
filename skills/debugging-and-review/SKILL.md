---
name: debugging-and-review
description: "Systematic root-cause debugging and correctness-focused code review workflow. Use when diagnosing runtime errors, tracing failing execution paths, or reviewing code for race conditions, resource leaks, and missing edge cases."
triggers: [root cause, stack trace, race condition, memory leak, edge case, diagnose]
---

# Debugging & Code Review Skill

## Root-Cause Debugging
1. Reproduce or trace the exact failing path from error message/log to source.
2. Form one hypothesis at a time and verify with targeted checks rather than guessing.
3. Fix the root cause and guard against regressions; do not mask errors with broad silent `catch` blocks.

## Code Review
- Prioritize correctness bugs, race conditions, resource leaks, and security issues over style nitpicks.
- Point out missing edge cases (`null`/`undefined`, empty arrays, network timeouts, timezone handling).
