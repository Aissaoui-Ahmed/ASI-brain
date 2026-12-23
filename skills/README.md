# Superintelligence skills

Skills are short, task-specific instructions that Superintelligence adds to a model prompt when their name, description, or trigger phrases match the user's request. The extension loads these bundled skills and workspace-local skills. It selects up to three matches per task. The `cognitive-architecture` skill is always loaded so the agent structures its reasoning before acting or answering. The agent can also load another skill on demand with `load_skill`.

To add a workspace skill, create `.superintelligence/skills/<skill-name>/SKILL.md` or `.agents/skills/<skill-name>/SKILL.md`. Use this format:

```markdown
---
name: api-design
description: Guidance for API design and endpoint changes
triggers: [api, endpoint, route, REST API]
---

Write task-specific guidance here. Keep it concise and grounded in the current project.
```

Use a unique lowercase name. `triggers` are optional when the description already says when the skill should be used. Folded YAML descriptions (`>-`) are supported. A workspace skill with the same name overrides the bundled skill, and `.superintelligence/skills` overrides `.agents/skills`. Always-on project rules can live in `AGENTS.md`, `GEMINI.md`, or `.superintelligence/rules/*.md`. Skills are prompt guidance only: they cannot run commands, bypass the reviewed-diff flow, or override the user's request and extension safety rules.
