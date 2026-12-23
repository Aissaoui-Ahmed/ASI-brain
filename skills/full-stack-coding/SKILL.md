---
name: full-stack-coding
description: "End-to-end full-stack engineering workflow covering codebase inspection, modular UI states, boundary validation, and change verification. Use as a general coding workflow across frontend, backend, and API tasks."
triggers: [full stack, frontend, backend, web app, landing page, website, api, feature]
---

# Full-Stack Coding Skill

## Workflow
1. Inspect existing project structure, conventions, types, and config before writing code.
2. Make small, targeted edits instead of rewriting unrelated files.
3. Match existing naming conventions, error handling, and linting rules.

## Frontend & Mobile/Desktop UI
- Keep components modular, accessible, and strongly typed.
- Handle loading, empty, and error states explicitly.
- Avoid unnecessary re-renders, layout shifts, or client-side secrets.

## Backend & APIs
- Validate all inputs at boundaries (query, body, headers, params).
- Return consistent HTTP status codes and structured error payloads.
- Keep business logic separate from route handlers/controllers.

## Verification
- Summarize exact files changed, assumptions made, and any remaining edge cases or tests to run.
