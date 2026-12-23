---
name: refactoring
description: Restructure code while preserving its public behavior
triggers: [refactor, refactoring, cleanup, simplify, reorganize, reduce duplication, improve structure]
---

- Identify the current behavior, callers, public interfaces, and nearby tests before changing structure.
- Keep the diff focused. Preserve behavior unless the user explicitly requested a behavior change.
- Avoid unrelated renames, formatting churn, dependency changes, and speculative abstractions.
- Return complete updated file contents for review and report any behavior that could not be verified.
