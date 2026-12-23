---
name: code-review
description: Review changes for concrete correctness, security, and reliability defects
triggers: [review, code review, inspect changes, find bugs, security review, audit, check errors]
---

- Review the diff against the surrounding code and project conventions. Prioritize concrete defects that can cause incorrect behavior, security exposure, data loss, or failed builds.
- For each finding, state the file and exact lines, explain the triggering conditions and impact, and suggest a focused fix.
- Separate confirmed defects from questions and style preferences. Do not invent missing context or report a missing symbol based only on partial excerpts.
- If no actionable defects are supported by the evidence, say so and identify any remaining verification limits.
