---
name: testing
description: Add or update automated tests using the project's existing test setup
triggers: [test, tests, testing, test file, test files, unit test, integration test, spec, regression]
---

- Inspect the package scripts, test configuration, and neighboring tests before choosing a test location or framework.
- Write focused tests for observable behavior and relevant edge cases. Reuse existing fixtures and avoid introducing dependencies without need.
- Do not claim a test passed unless it was run and its output was observed.
- Project test commands must run only through the configured Docker or Podman disposable-copy sandbox. If no sandbox is configured, provide the test files for diff review and explain that execution is blocked.
