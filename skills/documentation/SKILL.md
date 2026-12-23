---
name: documentation
description: Write accurate project documentation grounded in source files
triggers: [docs, documentation, readme, API reference, user guide, developer guide, project guide, document the project, create docs]
---

- Read the actual source, package metadata, and existing documentation relevant to the requested pages.
- Document commands, scripts, dependencies, APIs, and behavior only when verified in the workspace. Mark unknown details as unknown or omit them.
- Prefer updating the existing documentation structure. Create separate pages only when they improve navigation or the user requested them.
- Make examples executable and consistent with the source. Do not invent repository URLs, author names, licenses, features, test results, or package versions.
- Return complete file contents in the structured edits array so the user can review each diff.
