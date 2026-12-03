import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { diagnosticText } from './activity';

export const taskLabelDescription =
  'Short action-oriented purpose of this call (3–8 words, at most 80 characters). Always provide a meaningful label when possible. No credentials, private content, or raw commands.';
export const taskLabelSchema = z.string().max(80).optional().describe(taskLabelDescription);
export type RequestTask = Readonly<{
  requestId: string;
  label: string;
  source: 'agent' | 'generated';
}>;
const tasks = new AsyncLocalStorage<RequestTask>();
export const currentTask = () => tasks.getStore();
export function withTask<T>(task: RequestTask, run: () => T): T {
  return tasks.run(task, run);
}
/** Text only. Metadata is never interpreted as a command, instruction or permission. */
export function normalizeTaskLabel(value: unknown) {
  if (typeof value !== 'string') return '';
  return [
    ...diagnosticText(value.slice(0, 320))
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim(),
  ]
    .slice(0, 80)
    .join('');
}
const names: Record<string, string> = {
  discover: 'Discover available operations',
  'workspace.list': 'List authorized workspaces',
  'workspace.info': 'Inspect workspace information',
  'file.read': 'Read file contents',
  'file.write': 'Replace file contents',
  'file.replace': 'Edit file contents',
  'file.replaceMany': 'Apply file replacements',
  'file.changeSet': 'Apply file change set',
  'file.find': 'Find matching files',
  'file.search': 'Search workspace files',
  'file.patch': 'Apply versioned patch',
  'file.delete': 'Delete file',
  'directory.delete': 'Delete directory contents',
  'project.test': 'Run project tests',
  'project.build': 'Build project',
  'project.typecheck': 'Check project types',
  'project.lint': 'Lint project',
  'project.dev': 'Start development server',
  'git.status': 'Check Git working tree',
  'git.diff': 'Review Git changes',
  'git.show': 'Inspect commit metadata',
  'git.commit': 'Commit selected changes',
  'git.push': 'Push current branch',
  'job.output': 'Read process output',
  'job.stop': 'Stop managed process',
  'command.run': 'Run local command',
  'command.shell': 'Run local shell script',
  'http.request': 'Request managed local service',
  'http.authorizedRequest': 'Request authorized local service',
};
export function createTask(tool: string, operation: string, supplied?: unknown): RequestTask {
  const label = normalizeTaskLabel(supplied);
  const fallback =
    tool === 'discover'
      ? names.discover
      : Object.hasOwn(names, operation)
        ? names[operation]
        : /^[a-z][a-zA-Z0-9.]{0,99}$/.test(operation)
          ? normalizeTaskLabel(operation.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\./g, ' ')) ||
            'Execute tool call'
          : 'Execute tool call';
  return Object.freeze({
    requestId: randomUUID(),
    label: label || fallback,
    source: label ? 'agent' : 'generated',
  });
}
