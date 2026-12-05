import type { Summary } from './protocol';
import { motionDisclosure } from './motion';
import type { Decision, Group, Rules, WorkspaceGrant } from '../policy';
import {
  type AccessAgent,
  type AccessRoot,
  type AccessModel,
  type AccessPatch,
  type AccessOperation,
  applyPatch,
  accessOperations,
  targets,
  common,
  dirtyPatch,
  emptyPatch,
  grantDecision,
  agentShellDecision,
  permissionReason,
  bulkPatch,
  presetPatch,
} from '../core/access-model';
import { el, button, section, row, keyed, pill, glyph, agentAvatar, empty } from './components';

const permissionLabels: Record<Group, string> = {
  read: 'Read & inspect',
  edit: 'Create & edit',
  delete: 'Delete files',
  execute: 'Local commands',
  gitWrite: 'Git changes',
  external: 'External actions',
};
const decisions = ['allow', 'ask', 'block'] as const;
const allRules = ['inherit', ...decisions] as const;
const toolNames: Record<string, string> = {
  context: 'Context',
  read: 'Read',
  search: 'Search',
  edit: 'Edit',
  run: 'Run',
  process: 'Process',
  inspect: 'Inspect',
  action: 'Action',
};
export const permissionLabel = (v: string) =>
  (
    ({ allow: 'Allow', ask: 'Ask', block: 'Deny', inherit: 'Inherit', mixed: 'Mixed' }) as Record<
      string,
      string
    >
  )[v] || v;

export interface AccessEditor {
  scope: string;
  root: string;
  revision: string;
  patch: AccessPatch;
  pending: boolean;
  expanded: Map<string, boolean>;
  filter: string;
  select: (scope: string, root: string) => void;
  change: (patch: AccessPatch) => void;
  toggle: (tool: string, open: boolean) => void;
  search: (text: string) => void;
  save: () => void;
  reset: () => void;
  applyPreset: (id: string, preset: string) => void;
  workspaceAction: (id: string, peer: boolean) => void;
  configureShell: (id: string, policy: string) => void;
  tab: 'agents' | 'workspaces' | 'defaults';
  setTab: (tab: 'agents' | 'workspaces' | 'defaults') => void;
}

export function compactSelect<T extends string>(
  key: string,
  label: string,
  choices: readonly T[],
  value: T,
  disabled: boolean,
  change: (v: T) => void,
  format: (v: T) => string = permissionLabel,
) {
  const select = keyed(el('select', 'access-compact-select'), key);
  select.dataset.focus = key;
  select.setAttribute('aria-label', label);
  for (const v of choices) {
    const option = el('option', '', format(v));
    option.value = v;
    select.append(option);
  }
  if (!choices.includes(value)) {
    const option = el('option', '', format(value));
    option.value = value;
    option.disabled = true;
    select.append(option);
  }
  select.value = value;
  select.disabled = disabled;
  select.onchange = (event) => {
    const input = event.currentTarget as HTMLSelectElement;
    const next = input.value as T;
    input.value = value;
    if (!disabled && next !== value && choices.includes(next)) change(next);
  };
  return select;
}

type GrantRules = Pick<
  WorkspaceGrant,
  'rules' | 'toolRules' | 'overrides' | 'reviewAllows' | 'rememberedPush' | 'rememberedCalls'
>;
function profileName(grant: GrantRules, ops: AccessOperation[], presets: Record<string, Rules>) {
  const sameRecord = (a: Record<string, string> = {}, b: Record<string, string> = {}) =>
    Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => a[k] === b[k]);
  for (const [name, rules] of Object.entries(presets)) {
    const expected = applyPatch({ rules }, presetPatch(name, rules, ops), ops);
    if (
      sameRecord(grant.rules, expected.rules) &&
      sameRecord(grant.toolRules, expected.toolRules) &&
      sameRecord(grant.overrides, expected.overrides) &&
      [...(grant.reviewAllows || [])].sort().join('|') ===
        [...expected.reviewAllows].sort().join('|')
    )
      return name;
  }
  return 'Custom';
}
function blocked(s: Summary, p: AccessEditor) {
  return p.pending || s.busy || !!s.uiBusy || s.joined;
}
function hasGrant(a: AccessAgent, r: AccessRoot) {
  const grant = a.grants[r.id];
  return !!grant && (!r.generation || r.generation === grant.generation);
}
function disclosure(
  p: AccessEditor,
  key: string,
  title: string,
  content: () => HTMLElement,
  disabled = false,
) {
  const panel = keyed(el('div', 'access-disclosure'), key);
  const open = p.expanded.get(key) ?? false;
  motionDisclosure(panel, open);
  const head = button(
    '',
    () => p.toggle(key, !open),
    'access-tool-heading',
    disabled,
    key + '-toggle',
  );
  head.append(el('strong', '', title), el('span', 'motion-chevron'));
  head.setAttribute('aria-expanded', String(open));
  panel.append(head);
  if (open) panel.append(content());
  return panel;
}

function workspaceRow(
  s: Summary,
  p: AccessEditor,
  m: AccessModel,
  a: AccessAgent,
  r: AccessRoot,
  byWorkspace = false,
) {
  const key = a.id + ':' + r.id;
  const selected = p.scope === a.id && p.root === r.id;
  const dirty = dirtyPatch(p.patch);
  const locked = blocked(s, p) || (dirty && !selected);
  const existing = hasGrant(a, r);
  const access = selected && p.patch.access ? p.patch.access === 'allow' : existing;
  const source = existing ? a.grants[r.id] : m.defaults;
  const draft = selected ? applyPatch(source, p.patch, r.operations) : source;
  const presets = s.presets || {};
  const profile = profileName(draft, r.operations, presets);
  const value = access ? (a.turbo ? 'Turbo' : profile) : 'No access';
  const card = keyed(el('div', 'access-grant-row' + (selected ? ' selected' : '')), 'grant-' + key);
  const label = el('div', 'access-grant-label');
  label.append(
    byWorkspace
      ? agentAvatar(s.agentCards?.find((card) => card.id === a.id) || a, true)
      : glyph('folder'),
    el('strong', '', byWorkspace ? a.name : r.name),
  );
  const caption = !r.generation
    ? 'Offline'
    : access
      ? a.turbo
        ? 'Turbo active'
        : 'Authorized'
      : 'Not authorized';
  const status = el('span', 'muted', caption + (selected && dirty ? ' · Unsaved' : ''));
  label.append(status);
  const choices = a.turbo
    ? ['No access', 'Turbo']
    : ['No access', ...Object.keys(presets), 'Custom'];
  const select = compactSelect(
    'grant-profile-' + key,
    'Permission profile · ' + a.name + ' · ' + r.name,
    choices,
    value,
    locked || (!r.generation && !existing),
    (next) => {
      if (!selected) p.select(a.id, r.id);
      if (next === 'No access') {
        if (existing) p.change({ ...emptyPatch(), access: 'block' });
        else p.reset();
      } else if (a.turbo) {
        if (!existing) p.change({ ...emptyPatch(), access: 'allow' });
        else p.reset();
      } else if (next === 'Custom') {
        if (!existing) p.change({ ...emptyPatch(), access: 'allow' });
        p.toggle('@advanced', true);
      } else if (presets[next]) {
        p.change({
          ...emptyPatch(),
          ...presetPatch(next, presets[next], r.operations),
          ...(!existing ? { access: 'allow' as const } : {}),
        });
      }
    },
  );
  // Revoking the last grant requires revoking the credential, not creating a zero-root credential.
  if (existing && Object.keys(a.grants).length === 1)
    for (const option of select.options) if (option.value === 'No access') option.disabled = true;
  if (!r.generation && !existing) select.disabled = true;
  const edit = button(
    'Details',
    () => {
      if (!selected) p.select(a.id, r.id);
      p.toggle('@advanced', true);
    },
    'small',
    locked || !access,
    'grant-details-' + key,
  );
  card.append(label, select);
  if (access) card.append(edit);
  else card.classList.add('access-grant-simple');
  return card;
}

function grantDetails(s: Summary, p: AccessEditor, m: AccessModel) {
  const dirty = dirtyPatch(p.patch);
  const locked = blocked(s, p);
  const stale = p.revision !== m.revision;
  const agent = m.agents.find((a) => a.id === p.scope);
  const root = m.roots.find((r) => r.id === p.root);
  const isDefault = p.scope === 'defaults';
  const isBulk = p.scope === 'all';
  const single = !!agent && !!root;
  if (!isDefault && !isBulk && !single) return;
  const selected = targets(m, p.scope, p.root);
  const authorized = !!(single && hasGrant(agent!, root!));
  const canEdit =
    isDefault ||
    (isBulk
      ? selected.length > 0
      : (p.patch.access || (authorized ? 'allow' : 'block')) === 'allow');
  const entries = isDefault
    ? [m.defaults]
    : single && p.patch.access === 'allow' && !authorized
      ? [m.defaults]
      : selected.map((t) => t.grant);
  const ops = accessOperations(m, p.scope, p.root);
  const catalogs = entries.map((_, i) =>
    isDefault || single ? ops : m.roots.find((r) => r.id === selected[i]?.root)?.operations || ops,
  );
  const drafts = entries.map((g, i) => applyPatch(g, p.patch, catalogs[i]));
  const turboFor = (i: number) =>
    !isDefault &&
    (agent?.turbo === true || m.agents.find((a) => a.id === selected[i]?.agent)?.turbo === true);
  const shellFor = (i: number) =>
    agentShellDecision(
      p.patch.shell || m.shell,
      isDefault ? undefined : agent || m.agents.find((a) => a.id === selected[i]?.agent),
    );
  const effective = (op: AccessOperation) =>
    drafts.flatMap((g, i) =>
      catalogs[i].some((o) => o.id === op.id)
        ? [grantDecision(catalogs[i], g, shellFor(i), op.id, turboFor(i))]
        : [],
    );
  const turboTargets = isBulk ? entries.filter((_, i) => turboFor(i)).length : 0;
  const allTurbo = isBulk && entries.length > 0 && turboTargets === entries.length;
  const disabled = locked || !!agent?.turbo || allTurbo || !canEdit;
  const panel = section(
    isDefault
      ? 'Default permissions'
      : isBulk
        ? 'Bulk edit existing grants'
        : 'Permissions · ' + agent!.name + ' / ' + root!.name,
  );
  if (isBulk) {
    panel.append(
      el(
        'p',
        'muted',
        allTurbo
          ? 'All selected grants belong to Turbo agents. Switch an agent preset from Turbo to edit saved permissions.'
          : turboTargets > 0
            ? turboTargets +
              ' of ' +
              entries.length +
              ' selected grants have Turbo active and will keep their Turbo overlay until switched off.'
            : 'Applies only to existing grants. Turbo agents keep their effective overlay.',
      ),
    );
    panel.append(
      compactSelect(
        'access-bulk-root',
        'Bulk workspace scope',
        ['*', ...m.roots.map((r) => r.id)],
        p.root,
        locked || dirty,
        (id) => p.select('all', id),
        (id) => (id === '*' ? 'All existing grants' : m.roots.find((r) => r.id === id)?.name || id),
      ),
    );
    if (!entries.length) panel.append(el('p', 'muted', 'No existing grants match this scope.'));
  }
  if (single && !canEdit)
    panel.append(
      el(
        'p',
        'muted',
        p.patch.access === 'block'
          ? 'Access will be revoked when saved.'
          : 'No access. Choose a profile to authorize this workspace.',
      ),
    );
  if (isDefault)
    panel.append(
      el('p', 'muted', 'Applies to new grants only. Existing permissions stay unchanged.'),
    );
  if (canEdit && (isDefault || isBulk)) {
    const presets = s.presets || {};
    const profile = common(drafts.map((g, i) => profileName(g, catalogs[i], presets)));
    panel.append(
      compactSelect(
        'access-profile',
        'Permission profile',
        Object.keys(presets),
        profile,
        disabled,
        (n) => p.change({ ...p.patch, ...presetPatch(n, presets[n], ops) }),
      ),
    );
  }
  if (isDefault) {
    const line = el('div', 'access-inline');
    line.append(
      el('span', '', 'Global shell policy'),
      compactSelect(
        'permission-shell',
        'Global shell policy',
        decisions,
        p.patch.shell || m.shell,
        locked,
        (v) => p.change({ ...p.patch, shell: v }),
      ),
    );
    panel.append(line, el('p', 'muted', 'Global Deny blocks shell for every agent.'));
  }
  if (single && agent?.turbo && canEdit)
    panel.append(
      el('p', 'muted', 'Turbo is active. Switch preset from Turbo to edit saved permissions.'),
    );
  if (canEdit) {
    panel.append(
      disclosure(p, '@advanced', 'Advanced permissions', () => {
        const body = el('div', 'access-limits');
        const addRule = (label: string, select: HTMLSelectElement) => {
          const line = el('div', 'access-inline');
          line.append(el('span', '', label), select);
          body.append(line);
        };
        addRule(
          'All workspace tools',
          compactSelect(
            'permission-all',
            'All workspace tools',
            decisions,
            common(ops.flatMap(effective)),
            disabled,
            (v) => {
              if (v !== 'mixed') p.change(bulkPatch(p.patch, ops, v, isDefault));
            },
          ),
        );
        body.append(el('h3', 'eyebrow', 'Security limits'));
        for (const group of Object.keys(permissionLabels) as Group[])
          addRule(
            permissionLabels[group],
            compactSelect(
              'permission-' + group,
              permissionLabels[group],
              decisions,
              common(drafts.map((g) => g.rules[group])),
              disabled,
              (v) => {
                if (v !== 'mixed')
                  p.change({ ...p.patch, rules: { ...p.patch.rules, [group]: v } });
              },
            ),
          );
        body.append(el('h3', 'eyebrow', 'Tools & operations'));
        const search = keyed(el('input'), 'access-search');
        search.type = 'search';
        search.placeholder = 'Find an operation';
        search.setAttribute('aria-label', 'Filter operations');
        search.dataset.focus = 'access-search';
        search.value = p.filter;
        search.oninput = (event) => p.search((event.currentTarget as HTMLInputElement).value);
        body.append(search);
        const counts = ops.reduce(
          (acc, op) => {
            const values = effective(op);
            for (const d of decisions) if (values.includes(d)) acc[d]++;
            return acc;
          },
          { allow: 0, ask: 0, block: 0 },
        );
        body.append(
          row(
            pill(counts.allow + ' Allow', 'good'),
            button(counts.ask + ' Ask', () => p.search('@ask'), 'small', false, 'access-show-ask'),
            button(
              counts.block + ' Deny',
              () => p.search('@deny'),
              'small',
              false,
              'access-show-deny',
            ),
            button(
              p.filter === '@all' ? 'Collapse' : 'All',
              () => p.search(p.filter === '@all' ? '' : '@all'),
              'small',
              false,
              'access-show-all',
            ),
          ),
        );
        const q = p.filter.trim().toLowerCase();
        for (const tool of [...new Set(ops.map((o) => o.tool))]) {
          const all = ops.filter((o) => o.tool === tool);
          const visible = all.filter(
            (o) =>
              !q ||
              q === '@all' ||
              (q === '@ask'
                ? effective(o).includes('ask')
                : q === '@deny'
                  ? effective(o).includes('block')
                  : [o.id, o.description, tool].some((v) => v.toLowerCase().includes(q))),
          );
          if (!visible.length) continue;
          const card = keyed(el('article', 'access-tool-card'), 'tool-' + tool);
          const expanded = p.expanded.get(tool) ?? !!q;
          motionDisclosure(card, expanded);
          const head = button(
            '',
            () => p.toggle(tool, !expanded),
            'access-tool-heading',
            false,
            'tool-' + tool + '-toggle',
          );
          head.setAttribute('aria-expanded', String(expanded));
          head.append(
            el('strong', '', toolNames[tool] || tool),
            pill(permissionLabel(common(all.flatMap(effective)))),
            el('span', 'motion-chevron'),
          );
          card.append(head);
          const groupRule = common(drafts.map((g) => g.toolRules[tool] || 'inherit'));
          card.append(
            compactSelect(
              'tool-' + tool,
              (toolNames[tool] || tool) + ' tool rule',
              allRules,
              groupRule,
              disabled,
              (v) => {
                if (v !== 'mixed')
                  p.change({
                    ...p.patch,
                    tools: { ...p.patch.tools, [tool]: v },
                    operations: {
                      ...p.patch.operations,
                      ...Object.fromEntries(all.map((o) => [o.id, 'inherit'])),
                    },
                  });
              },
            ),
          );
          if (expanded)
            for (const op of visible) {
              const item = keyed(el('div', 'access-operation'), op.id);
              const state = common(effective(op));
              item.append(
                row(el('strong', '', op.id), pill(permissionLabel(state))),
                el('p', 'muted', op.description),
              );
              if (state !== 'allow') {
                const reasons = [
                  ...new Set(
                    drafts.flatMap((g, i) => {
                      const actual = catalogs[i].find((o) => o.id === op.id);
                      return actual &&
                        grantDecision(catalogs[i], g, shellFor(i), op.id, turboFor(i)) !== 'allow'
                        ? [permissionReason(actual, g, shellFor(i), catalogs[i], turboFor(i))]
                        : [];
                    }),
                  ),
                ];
                if (reasons.length) item.append(el('p', 'muted', reasons.join(' · ')));
              }
              item.append(
                compactSelect(
                  'op-' + op.id,
                  op.id + ' rule',
                  allRules,
                  common(drafts.map((g) => g.overrides[op.id] || 'inherit')),
                  disabled,
                  (v) => {
                    if (v !== 'mixed')
                      p.change({ ...p.patch, operations: { ...p.patch.operations, [op.id]: v } });
                  },
                ),
              );
              card.append(item);
            }
          body.append(card);
        }
        body.append(
          el('p', 'muted', 'Discovery and workspace listing are protected system functions.'),
        );
        return body;
      }),
    );
  }
  if (single && authorized && !agent?.turbo && canEdit) {
    const saved = agent!.grants[root!.id].rememberedCalls || [];
    if (saved.length)
      panel.append(
        disclosure(p, '@remembered', 'Remembered approvals · ' + saved.length, () => {
          const body = el('div', 'access-limits');
          for (const key of saved) {
            const revoked = p.patch.revokeRemembered?.includes(key);
            body.append(
              row(
                el('span', '', key.split(':')[0]),
                button(
                  revoked ? 'Undo' : 'Revoke',
                  () =>
                    p.change({
                      ...p.patch,
                      revokeRemembered: revoked
                        ? (p.patch.revokeRemembered || []).filter((k) => k !== key)
                        : [...(p.patch.revokeRemembered || []), key],
                    }),
                  'small',
                  locked,
                  'remembered-' + key,
                ),
              ),
            );
          }
          return body;
        }),
      );
  }
  if (stale && dirty)
    panel.append(el('p', 'error', 'Permissions changed. Reset the draft before saving.'));
  if (dirty) panel.append(el('p', 'muted', 'Save or reset before switching agent or workspace.'));
  if (dirty || p.pending) {
    const actions = row(
      button('Reset', p.reset, 'small', locked || !dirty, 'permission-reset'),
      button(
        p.pending ? 'Saving…' : 'Save permissions',
        p.save,
        'primary',
        locked || !dirty || stale,
        'permission-save',
      ),
    );
    actions.classList.add('access-save-actions');
    panel.append(actions);
  }
  return panel;
}

export function accessEditor(s: Summary, p: AccessEditor, deviceTools?: HTMLElement) {
  const body = el('div', 'stack');
  const m = s.accessModel;
  if (!m) {
    body.append(section('Access'), empty('Access editor is loading.'));
    return body;
  }
  const dirty = dirtyPatch(p.patch);
  const locked = blocked(s, p);
  if (p.tab === 'defaults') {
    const detail = grantDetails(s, p, m);
    if (detail) body.append(detail);
    return body;
  }
  if (p.tab === 'workspaces') {
    for (const r of m.roots) {
      const card = keyed(el('article', 'workspace-card'), 'workspace-' + r.id);
      const head = el('div', 'workspace-card-head');
      const identity = el('div', 'workspace-card-identity');
      const icon = glyph('folder');
      icon.classList.add('workspace-card-icon');
      const copy = el('div', 'workspace-card-copy');
      const count = m.agents.filter((a) => hasGrant(a, r)).length;
      const kind = !r.generation
        ? 'Offline'
        : r.kind === 'peer'
          ? 'Joined window'
          : r.kind === 'folder'
            ? 'Local folder'
            : 'Editor workspace';
      copy.append(
        el('strong', '', r.name),
        el('span', 'muted', kind + ' · ' + count + (count === 1 ? ' agent' : ' agents')),
      );
      identity.append(icon, copy);
      head.append(identity);
      if (r.generation) {
        const controls = el('div', 'workspace-card-actions');
        const action = (peer: boolean) => {
          const title = (peer ? 'Disconnect joined window' : 'Remove workspace') + ' · ' + r.name;
          const control = button(
            '',
            () => p.workspaceAction(r.id, peer),
            'small workspace-icon-action',
            locked || dirty || !s.connected,
            (peer ? 'workspace-disconnect-' : 'workspace-remove-') + r.id,
          );
          control.title = title;
          control.setAttribute('aria-label', title);
          control.append(glyph(peer ? 'stop' : 'delete'));
          return control;
        };
        if (r.kind === 'peer') controls.append(action(true));
        controls.append(action(false));
        head.append(controls);
      }
      card.append(head);
      if (!m.agents.length) card.append(empty('No agents connected.'));
      for (const a of m.agents) card.append(workspaceRow(s, p, m, a, r, true));
      body.append(card);
    }
    if (!m.roots.length) body.append(empty('No authorized workspaces.'));
    const detail = p.scope === 'defaults' || p.scope === 'all' ? undefined : grantDetails(s, p, m);
    if (detail) body.append(detail);
    return body;
  }
  if (!m.agents.length) {
    body.append(empty('Connect an agent to manage workspace access.'));
    return body;
  }
  const isBulk = p.scope === 'all';
  const agent = isBulk ? undefined : m.agents.find((a) => a.id === p.scope);
  if (!isBulk && !agent) {
    body.append(empty('Connect an agent to manage workspace access.'));
    return body;
  }
  const identity = section('Agent');
  identity.append(
    compactSelect(
      'access-agent',
      'Agent',
      [...m.agents.map((a) => a.id), 'all'],
      isBulk ? 'all' : agent!.id,
      locked || dirty,
      (id) => p.select(id, '*'),
      (id) =>
        id === 'all' ? 'All agents (Bulk edit)' : m.agents.find((a) => a.id === id)?.name || id,
    ),
  );
  if (isBulk) {
    body.append(identity);
    const detail = grantDetails(s, p, m);
    if (detail) body.append(detail);
    return body;
  }
  const presets = s.presets || {};
  const grantProfiles = m.roots
    .filter((r) => hasGrant(agent!, r))
    .map((r) => profileName(agent!.grants[r.id], r.operations, presets));
  const commonProfile = grantProfiles.length ? common(grantProfiles) : 'Auto';
  const currentPreset = agent!.turbo
    ? 'Turbo'
    : commonProfile === 'mixed'
      ? 'Custom'
      : commonProfile;
  const presetLine = el('div', 'access-inline');
  presetLine.append(
    el('span', '', 'Permission preset'),
    compactSelect(
      'access-preset',
      'Permission preset',
      [...Object.keys(presets), 'Turbo'],
      currentPreset,
      locked || dirty,
      (value) => p.applyPreset(agent!.id, value),
      (v) => v,
    ),
  );
  const presetCopy =
    currentPreset === 'Turbo'
      ? 'All authorized workspace operations are allowed, subject to shell policy.'
      : currentPreset === 'Safe'
        ? 'Read-only across authorized workspaces.'
        : currentPreset === 'Auto'
          ? 'Ask before workspace changes; remember approved calls.'
          : currentPreset === 'Developer'
            ? 'Edit, test, build and commit; review risky actions.'
            : 'Custom per-workspace or tool rules active.';
  identity.append(presetLine, el('p', 'muted', presetCopy));
  body.append(identity);
  const workspaces = section('Workspace access');
  for (const r of m.roots) workspaces.append(workspaceRow(s, p, m, agent!, r));
  if (!m.roots.length) workspaces.append(empty('No registered workspaces.'));
  workspaces.append(
    el(
      'p',
      'muted',
      'Grant or revoke folders, or pick a per-folder profile. Use Details for individual tools. Revoke the credential in Agents to remove its final grant.',
    ),
  );
  body.append(workspaces);
  const detail = grantDetails(s, p, m);
  if (detail) body.append(detail);
  const devices = section('Agent-wide permissions');
  const shell = el('div', 'access-inline');
  shell.append(
    el('span', '', 'Shell execution'),
    compactSelect(
      'access-shell',
      'Shell execution',
      ['inherit', 'inheritTurbo', ...decisions],
      agent!.shellPermission || (agent!.turboShell ? 'inheritTurbo' : 'inherit'),
      locked || dirty,
      (v) => p.configureShell(agent!.id, v),
      (v) => (v === 'inheritTurbo' ? 'Inherit (Turbo allows)' : permissionLabel(v)),
    ),
  );
  devices.append(
    shell,
    el(
      'p',
      'muted',
      'Effective shell: ' +
        permissionLabel(agentShellDecision(m.shell, agent!)) +
        ' · Global Deny always applies.',
    ),
  );
  if (deviceTools?.childElementCount) devices.append(...Array.from(deviceTools.children));
  devices.append(
    el('p', 'muted', 'Agent-wide changes apply immediately after any required confirmation.'),
  );
  body.append(devices);
  return body;
}
