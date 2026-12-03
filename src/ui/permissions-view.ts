/** Permission drafts are local UI state until explicitly saved; the host rejects stale snapshots. */
import type { PermissionState, Summary } from './protocol';
import type { Decision, Group, Rules } from '../policy';
import { el, button, section, segments, detail, row, keyed, pill } from './components';
export const permissionLabels: Record<Group, string> = {
  read: 'Read & inspect',
  edit: 'Create & edit',
  delete: 'Delete files',
  execute: 'Local commands',
  gitWrite: 'Git mutations',
  external: 'External actions',
};
const decisions = ['allow', 'ask', 'block'] as const;
const label = (v: Decision) => (v === 'allow' ? 'Allow' : v === 'ask' ? 'Ask' : 'Deny');
export const samePermissions = (a: PermissionState, b: PermissionState) =>
  a.shell === b.shell &&
  Object.keys(permissionLabels).every((g) => a.rules[g as Group] === b.rules[g as Group]);
export interface PermissionEditor {
  base: PermissionState;
  draft: PermissionState;
  pending: boolean;
  change: (next: PermissionState) => void;
  save: () => void;
  reset: () => void;
}
export function permissionState(s: Summary): PermissionState {
  const rules = {} as Rules;
  for (const key of Object.keys(permissionLabels) as Group[]) {
    const v = s.rules?.[key];
    rules[key] = v === 'allow' || v === 'block' ? v : 'ask';
  }
  return { rules, shell: s.shellPermission || 'ask' };
}
/** Keep defaults and workspace-wide shell policy distinct; disable saving stale or unchanged drafts. */
export function permissionEditor(s: Summary, p: PermissionEditor) {
  const root = section('Default permissions'),
    stale = !samePermissions(p.base, permissionState(s)),
    dirty = !samePermissions(p.base, p.draft);
  root.append(
    el(
      'p',
      'muted',
      'Defaults apply to new agents. Inherited shell settings use the workspace default; global Deny applies to every agent.',
    ),
  );
  const select = keyed(el('select'), 'permission-preset');
  select.dataset.focus = 'permission-preset';
  select.setAttribute('aria-label', 'Permission preset');
  const presets = s.presets || {};
  const selected =
    Object.keys(presets).find((n) =>
      Object.keys(permissionLabels).every(
        (g) => presets[n][g as Group] === p.draft.rules[g as Group],
      ),
    ) || 'Custom';
  for (const name of [...Object.keys(presets), 'Custom']) {
    const option = el('option', '', name);
    option.value = name;
    select.append(option);
  }
  select.value = selected;
  select.disabled = p.pending || !!s.busy;
  select.onchange = (e) => {
    const value = (e.currentTarget as HTMLSelectElement).value;
    if (presets[value]) p.change({ ...p.draft, rules: { ...presets[value] } });
  };
  root.append(select);
  for (const key of Object.keys(permissionLabels) as Group[]) {
    const r = keyed(el('div', 'permission-edit-row'), key);
    r.append(
      el('span', 'permission-label', permissionLabels[key]),
      segments(
        permissionLabels[key],
        decisions,
        p.draft.rules[key],
        (value) => p.change({ ...p.draft, rules: { ...p.draft.rules, [key]: value } }),
        'permission-' + key,
        label,
      ),
    );
    root.append(r);
  }
  const shell = keyed(el('div', 'permission-edit-row'), 'shell');
  shell.append(
    el('span', 'permission-label', 'Shell execution'),
    segments(
      'Shell execution',
      decisions,
      p.draft.shell,
      (shell) => p.change({ ...p.draft, shell }),
      'permission-shell',
      label,
    ),
  );
  root.append(shell);
  root.append(
    el(
      'p',
      'muted',
      p.draft.shell === 'allow'
        ? 'Shell Allow permits unattended scripts with full local OS privileges for inheriting agents. Normal workspace and operation blocks still apply.'
        : 'Shell is independent of the preset. Individual shell settings may override Ask; global Deny cannot be overridden.',
    ),
  );
  if (stale) root.append(el('p', 'error', 'Saved permissions changed. Reset before saving.'));
  if (dirty) root.append(el('p', 'muted', 'Unsaved changes'));
  const footer = row(
    button('Reset', p.reset, 'small', p.pending || (!dirty && !stale), 'permission-reset'),
    button(
      p.pending ? 'Saving...' : 'Save permissions',
      p.save,
      'primary',
      !dirty || stale || p.pending || !!s.busy || !!s.uiBusy,
      'permission-save',
    ),
  );
  root.append(footer);
  for (const b of root.querySelectorAll<HTMLButtonElement>('.segment'))
    b.disabled = p.pending || !!s.busy;
  return root;
}
