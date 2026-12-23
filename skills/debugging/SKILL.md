---
name: debugging
description: Trace and diagnose bugs, errors, crashes, and unexpected behavior
triggers: [debug, debugging, bug, error, errors, exception, crash, failing, failure, timeout, not working, issue, investigate]
---

- Start from the observed failure and trace the narrowest relevant code path, including callers, error handling, and configuration.
- Separate verified causes from plausible causes. Do not label a hypothesis as the root cause without evidence.
- Prefer the smallest fix that addresses the cause. Include a regression test when the project has an established test framework and the user asked for tests or verification.
- Do not claim commands or tests ran unless their sandbox output was observed. Explain required setup when execution cannot proceed.
