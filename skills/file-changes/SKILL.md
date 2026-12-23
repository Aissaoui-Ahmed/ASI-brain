---
name: file-changes
description: Create, edit, and organize project files from natural-language requests
triggers: [create file, create files, new file, edit file, edit files, write file, write files, add file, add files, create docs, create documentation, create tests, test files, implement feature, make a file]
---

- Treat requests to create, edit, or remove files as requests for actual workspace changes, not as requests for a plan only.
- Inspect the relevant project structure and existing neighboring files before choosing paths or formats.
- Return every requested change in the structured edits array with a workspace-relative path and complete file content. Mark new files `create`, existing files `replace`, and removals `delete`.
- For multiple files, include all requested files in one proposal. Preserve unrelated content and follow local naming, formatting, and dependency conventions.
- Never write directly to the workspace. Let the extension show diffs and wait for the user's approval before applying them.
