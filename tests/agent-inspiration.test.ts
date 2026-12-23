import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { listSkillCatalog, loadAlwaysOnSkills, loadSkill, matchSkills } from '../src/skills';
import { expandSlashCommand } from '../src/taskIntent';
import { loadWorkspaceRules } from '../src/workspaceRules';

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'asi-brain-inspire-'));
  try { await run(dir); }
  finally { await fs.rm(dir, { recursive: true, force: true }); }
}

describe('workspace rules and skills', () => {
  it('loads AGENTS.md and local rule files while skipping secrets', async () => {
    await withTempDir(async dir => {
      await fs.writeFile(path.join(dir, 'AGENTS.md'), 'Prefer small focused modules.\n');
      await fs.mkdir(path.join(dir, '.superintelligence', 'rules'), { recursive: true });
      await fs.writeFile(path.join(dir, '.superintelligence', 'rules', 'style.md'), 'Use existing naming.\n');
      await fs.writeFile(path.join(dir, 'GEMINI.md'), 'api_key=abcdefghijklmnop\n');
      const rules = await loadWorkspaceRules(dir);
      assert.match(rules, /Prefer small focused modules/);
      assert.match(rules, /Use existing naming/);
      assert.doesNotMatch(rules, /abcdefghijklmnop/);
    });
  });

  it('loads Antigravity-style skills from .agents/skills and matches on description', async () => {
    await withTempDir(async dir => {
      const skillDir = path.join(dir, '.agents', 'skills', 'api-design');
      await fs.mkdir(skillDir, { recursive: true });
      await fs.writeFile(path.join(skillDir, 'SKILL.md'), `---
name: api-design
description: >-
  Use when changing REST API endpoints, routes, or request validation.
---

Keep handlers thin and validate request bodies.
`);
      const extensionRoot = path.join(dir, 'extension');
      await fs.mkdir(path.join(extensionRoot, 'skills'), { recursive: true });
      const matched = await matchSkills(extensionRoot, dir, 'please update the REST API endpoints');
      assert.equal(matched[0]?.name, 'api-design');
      const catalog = await listSkillCatalog(extensionRoot, dir);
      assert.equal(catalog.some(item => item.name === 'api-design'), true);
      const loaded = await loadSkill(extensionRoot, dir, 'api-design');
      assert.match(loaded.content, /validate request bodies/);
    });
  });

  it('lets .superintelligence skills override .agents skills with the same name', async () => {
    await withTempDir(async dir => {
      await fs.mkdir(path.join(dir, '.agents', 'skills', 'docs'), { recursive: true });
      await fs.mkdir(path.join(dir, '.superintelligence', 'skills', 'docs'), { recursive: true });
      await fs.writeFile(path.join(dir, '.agents', 'skills', 'docs', 'SKILL.md'), `---
name: docs
description: Write project documentation
triggers: [docs]
---

Use the agents copy.
`);
      await fs.writeFile(path.join(dir, '.superintelligence', 'skills', 'docs', 'SKILL.md'), `---
name: docs
description: Write project documentation
triggers: [docs]
---

Use the superintelligence copy.
`);
      const loaded = await loadSkill(path.join(dir, 'missing-extension'), dir, 'docs');
      assert.match(loaded.content, /superintelligence copy/);
    });
  });

  it('expands the /memory slash command', () => {
    assert.match(expandSlashCommand('/memory'), /project memory/i);
    assert.match(expandSlashCommand('/memory delete the old API note'), /delete the old API note/);
  });
});

describe('cognitive architecture skill', () => {
  it('loads the always-on reasoning skill even when the prompt is unrelated', async () => {
    const extensionRoot = path.resolve(__dirname, '..', '..');
    await withTempDir(async dir => {
      const alwaysOn = await loadAlwaysOnSkills(extensionRoot, dir);
      assert.equal(alwaysOn[0]?.name, 'cognitive-architecture');
      assert.match(alwaysOn[0]?.instructions ?? '', /Perceive/);
      const matched = await matchSkills(extensionRoot, dir, 'rename the helper');
      assert.equal(matched.some(skill => skill.name === 'cognitive-architecture'), false);
    });
  });
});
