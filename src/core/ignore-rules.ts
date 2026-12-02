import ignore, { type Ignore } from 'ignore';
import { readFile, stat } from 'node:fs/promises';
import * as path from 'node:path';
import type { Workspace } from '../workspace';
/** Respect local nested .gitignore files for recursive discovery. Not a security boundary. */
export class IgnoreRules {
  private cache = new Map<string, Ignore | undefined>();
  constructor(private workspace: Workspace) {}
  private async load(dir: string) {
    if (this.cache.has(dir)) return this.cache.get(dir);
    let rules: Ignore | undefined;
    try {
      const target = await this.workspace.resolve(
        path.relative(this.workspace.root, path.join(dir, '.gitignore')),
      );
      const st = await stat(target);
      if (st.isFile() && st.size <= 128000)
        rules = ignore({ ignorecase: process.platform === 'win32' }).add(
          await readFile(target, 'utf8'),
        );
    } catch {}
    this.cache.set(dir, rules);
    return rules;
  }
  async ignored(target: string, isDirectory: boolean) {
    const rel = path.relative(this.workspace.root, target);
    if (!rel || path.isAbsolute(rel) || rel === '..' || rel.startsWith('..' + path.sep))
      return false;
    const parts = rel.split(path.sep);
    let dir = this.workspace.root,
      blocked = false;
    for (let i = 0; i < parts.length; i++) {
      const rules = await this.load(dir);
      const relative = parts.slice(i).join('/') + (isDirectory ? '/' : '');
      if (rules) {
        const decision = rules.test(relative);
        if (decision.ignored) blocked = true;
        else if (decision.unignored) blocked = false;
      }
      dir = path.join(dir, parts[i]);
    }
    return blocked;
  }
}
