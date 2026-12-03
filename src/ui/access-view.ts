import type { Summary } from './protocol';
import { motionDisclosure, motionMark } from './motion';
import type { Decision, Group, WorkspaceGrant } from '../policy';
import {
  type AccessPatch,
  type AccessOperation,
  type OperationRule,
  applyPatch,
  accessOperations,
  targets,
  common,
  dirtyPatch,
  grantDecision,
  agentShellDecision,
  permissionReason,
  operationDependencies,
  bulkPatch,
  presetPatch,
} from '../core/access-model';
import { el, button, section, segments, row, keyed, pill } from './components';
export const permissionLabels: Record<Group, string> = {
  read: 'Read & inspect',
  edit: 'Create & edit',
  delete: 'Delete files',
  execute: 'Local commands',
  gitWrite: 'Git mutations',
  external: 'External actions',
};
const decisions = ['allow', 'ask', 'block'] as const;
const allRules = ['inherit', ...decisions] as const;
const display = (v: string) =>
  v === 'allow'
    ? 'Allow'
    : v === 'ask'
      ? 'Ask'
      : v === 'block'
        ? 'Deny'
        : v === 'inherit'
          ? 'Inherit'
          : 'Mixed';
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
  configurePreset?: (id: string, preset: string) => void;
  configureShell?: (id: string, policy: string) => void;
  tab: 'permissions' | 'workspaces';
  setTab: (tab: 'permissions' | 'workspaces') => void;
}
const tools = [
  'context',
  'read',
  'search',
  'edit',
  'run',
  'process',
  'inspect',
  'action',
  'discover',
];
const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
function selectControl(
  label: string,
  options: { value: string; label: string }[],
  value: string,
  disabled: boolean,
  onChange: (s: string) => void,
) {
  const root = el('div', 'access-select');
  const labelNode = el('label', 'permission-label', label);
  const select = keyed(el('select'), 'access-' + label);
  select.dataset.focus = 'access-' + label;
  select.setAttribute('aria-label', label);
  for (const opt of options) {
    const o = el('option', '', opt.label);
    o.value = opt.value;
    select.append(o);
  }
  select.value = value;
  select.disabled = disabled;
  select.onchange = (e) => {
    const control = e.currentTarget as HTMLSelectElement;
    const next = control.value;
    control.value = value;
    if (next !== value) onChange(next);
  };
  root.append(labelNode, select);
  return root;
}
export function accessEditor(s: Summary, p: AccessEditor, deviceTools?: HTMLElement) {
  const m = s.accessModel;
  const root = section('Permissions');
  if (!m) {
    root.append(el('p', 'muted', 'Access editor is loading.'));
    return root;
  }
  const dirty = dirtyPatch(p.patch),
    stale = p.revision !== m.revision,
    locked = p.pending || s.busy || !!s.uiBusy || s.joined;
  const set = (patch: AccessPatch) => p.change(patch);
  const ops = accessOperations(m, p.scope, p.root);
  const selected = targets(m, p.scope, p.root);
  const agent = m.agents.find((a) => a.id === p.scope);
  const selectedRoot = m.roots.find((r) => r.id === p.root);
  const single = !!agent && p.root !== '*';
  const authorized =
    !!selected.length &&
    (!selectedRoot?.generation || selected[0].grant.generation === selectedRoot.generation);
  const currentAccess = p.patch.access || (authorized ? 'allow' : 'block');
  const canEdit =
    p.scope === 'defaults' || (single ? currentAccess === 'allow' : selected.length > 0);
  const entries: Pick<
    WorkspaceGrant,
    'rules' | 'overrides' | 'toolRules' | 'rememberedPush' | 'reviewAllows'
  >[] =
    p.scope === 'defaults'
      ? [m.defaults]
      : single && p.patch.access === 'allow' && !authorized
        ? [m.defaults]
        : selected.map((t) => t.grant);
  const catalogs = entries.map((_, i) =>
    p.scope === 'defaults'
      ? ops
      : single && p.patch.access === 'allow' && !authorized
        ? ops
        : m.roots.find((r) => r.id === selected[i]?.root)?.operations || ops,
  );
  const drafts = entries.map((e, i) => applyPatch(e, p.patch, catalogs[i]));
  const turboFor = (i: number) =>
    p.scope !== 'defaults' &&
    (agent?.turbo === true ||
      m.agents.some((a) => a.id === selected[i]?.agent && a.turbo === true));
  const shellFor = (i: number) =>
    agentShellDecision(
      p.patch.shell || m.shell,
      p.scope === 'defaults'
        ? undefined
        : agent || m.agents.find((a) => a.id === selected[i]?.agent),
    );
  const effective = new Map(
    ops.map((o) => [
      o.id,
      drafts.flatMap((d, i) =>
        catalogs[i].some((item) => item.id === o.id)
          ? [grantDecision(catalogs[i], d, shellFor(i), o.id, turboFor(i))]
          : [],
      ),
    ]),
  );
  const effectiveValues = (o: AccessOperation) => effective.get(o.id) || [];
  const presets = s.presets || {};
  const presetGrants = agent
    ? Object.entries(agent.grants).map(([id, grant]) => ({
        grant,
        ops: m.roots.find((r) => r.id === id)?.operations || m.operations,
      }))
    : drafts.map((grant, i) => ({ grant, ops: catalogs[i] }));
  const activePreset =
    Object.keys(presets).find(
      (n) =>
        presetGrants.length &&
        presetGrants.every(({ grant, ops: catalog }) => {
          const expected = applyPatch(
            { rules: presets[n], toolRules: {}, overrides: {} },
            presetPatch(n, presets[n], catalog),
            catalog,
          );
          return (
            Object.keys(permissionLabels).every(
              (k) => grant.rules[k as Group] === expected.rules[k as Group],
            ) &&
            Object.keys(grant.toolRules || {}).length === 0 &&
            [
              ...new Set([
                ...Object.keys(grant.overrides || {}),
                ...Object.keys(expected.overrides),
              ]),
            ].every((key) => grant.overrides?.[key] === expected.overrides[key])
          );
        }),
    ) || 'Custom';
  const advancedOpen = p.expanded.get('@advanced') ?? false;
  const advancedPanel = keyed(el('div', 'access-limits'), 'access-advanced');
  motionDisclosure(advancedPanel, advancedOpen);
  const advancedHeader = button(
    '',
    () => p.toggle('@advanced', !advancedOpen),
    'access-tool-heading',
    false,
    'access-advanced-toggle',
  );
  advancedHeader.append(el('strong', '', 'Advanced permissions'), el('span', 'motion-chevron'));
  advancedHeader.setAttribute('aria-expanded', String(advancedOpen));
  advancedPanel.append(advancedHeader);
  const advanced = el('div', 'stack');
  root.append(
    selectControl(
      'Permission scope',
      [
        { value: 'defaults', label: 'Default permissions' },
        { value: 'all', label: 'All agents' },
        ...m.agents.map((a) => ({ value: a.id, label: a.name })),
      ],
      p.scope,
      locked || dirty,
      (scope) => p.select(scope, '*'),
    ),
  );
  if (p.scope !== 'defaults')
    root.append(
      selectControl(
        'Workspace',
        [
          { value: '*', label: 'All existing grants' },
          ...m.roots.map((r) => ({
            value: r.id,
            label: r.name + (r.generation ? '' : ' (offline)'),
          })),
        ],
        p.root,
        locked || dirty,
        (r) => p.select(p.scope, r),
      ),
    );
  root.append(
    el(
      'p',
      'muted',
      p.scope === 'defaults'
        ? 'New agents inherit these settings. Existing grants are unchanged.'
        : p.scope === 'all'
          ? 'Bulk changes apply to existing grants only, never add workspace access.'
          : 'Manage this agent’s existing grants, or select a connected workspace to authorize it.',
    ),
  );
  if (agent && p.configurePreset) {
    root.append(
      selectControl(
        'Permission preset',
        [
          'Safe',
          'Auto',
          'Developer',
          'Turbo',
          ...(activePreset === 'Custom' ? ['Custom'] : []),
        ].map((n) => ({ value: n, label: n })),
        agent.turbo ? 'Turbo' : activePreset,
        locked || dirty,
        (n) => {
          if (n !== 'Custom') p.configurePreset!(agent.id, n);
        },
      ),
      el(
        'p',
        'muted',
        agent.turbo
          ? 'Turbo overrides workspace rules; hard security limits still apply.'
          : 'Presets apply to all existing grants for this agent.',
      ),
    );
  } else if (p.scope === 'all' && m.agents.some((a) => a.turbo)) {
    root.append(
      el(
        'p',
        'muted',
        'Turbo-enabled agents override saved rules. Select an individual agent to change its preset.',
      ),
    );
  }
  if (agent && p.configureShell) {
    advanced.append(
      selectControl(
        'Shell policy',
        [
          { value: 'inherit', label: 'Inherit' },
          { value: 'inheritTurbo', label: 'Inherit + Turbo shell' },
          { value: 'allow', label: 'Allow' },
          { value: 'ask', label: 'Ask' },
          { value: 'block', label: 'Deny' },
        ],
        agent.shellPermission || (agent.turboShell ? 'inheritTurbo' : 'inherit'),
        locked || dirty,
        (v) => p.configureShell!(agent.id, v),
      ),
      el(
        'p',
        'muted',
        'Effective: ' +
          display(agentShellDecision(m.shell, agent)) +
          ' · Global Deny always applies. Shell runs with OS privileges.',
      ),
    );
  }
  if (single) {
    const a = el('div', 'permission-edit-row');
    a.append(
      el('span', 'permission-label', 'Workspace access'),
      segments(
        'Workspace access',
        decisions.filter((x) => x !== 'ask') as ('allow' | 'block')[],
        currentAccess,
        (v) => set({ ...p.patch, access: v }),
        'workspace-access',
        (v) => (v === 'allow' ? 'Authorized' : 'Blocked'),
      ),
    );
    for (const b of a.querySelectorAll<HTMLButtonElement>('button'))
      b.disabled =
        locked ||
        (b.dataset.focus?.endsWith('-allow') === true && !selectedRoot?.generation) ||
        (b.dataset.focus?.endsWith('-block') === true && !selected.length);
    root.append(a);
  }
  if (!canEdit)
    root.append(
      el(
        'p',
        'muted',
        'No editable grant. Select an authorized workspace or explicitly authorize a connected workspace.',
      ),
    );
  if (canEdit) {
    const counts = { allow: 0, ask: 0, block: 0 };
    for (const op of ops) {
      const values = effectiveValues(op);
      if (values.includes('block')) counts.block++;
      if (values.includes('ask')) counts.ask++;
      if (values.length && values.every((v) => v === 'allow')) counts.allow++;
    }
    const summary = el('div', 'access-limits');
    summary.append(
      el('h3', 'eyebrow', 'Workspace permissions · ' + ops.length + ' operations'),
      row(
        pill(counts.allow + ' Allow', 'good'),
        button(counts.ask + ' Ask', () => p.search('@ask'), 'small', false, 'access-show-ask'),
        button(counts.block + ' Deny', () => p.search('@deny'), 'small', false, 'access-show-deny'),
      ),
      el(
        'p',
        'muted',
        'Counts reflect the selected scope, including unsaved changes. Mixed grants may count in both Ask and Deny.',
      ),
      button(
        p.filter === '@all' ? 'Hide all operations' : 'Show all operations',
        () => p.search(p.filter === '@all' ? '' : '@all'),
        'secondary',
        false,
        'access-show-all',
      ),
    );
    if (p.scope === 'defaults' && m.agents.length)
      summary.append(
        el(
          'p',
          'muted',
          'Defaults do not change connected agents. Select All agents to change their effective permissions.',
        ),
      );
    root.append(summary);
    const master = el('div', 'permission-edit-row');
    const globalRule = common(ops.flatMap(effectiveValues));
    master.append(
      el(
        'span',
        'permission-label',
        'All workspace tools' + (globalRule === 'mixed' ? ' · Mixed' : ''),
      ),
      segments<Decision | 'mixed'>(
        'All workspace tools',
        decisions,
        globalRule,
        (v) => {
          if (v !== 'mixed') set(bulkPatch(p.patch, ops, v, p.scope === 'defaults'));
        },
        'permission-all',
        display,
      ),
      el(
        'p',
        'muted',
        'Applies to workspace tools only. Allow enables unattended operations within hard security limits. Save to apply.',
      ),
    );
    advanced.append(master);
    const limits = el('div', 'access-limits');
    limits.append(
      el('h3', 'eyebrow', 'Security limits'),
      el('p', 'muted', 'Hard denies take precedence over every tool and operation rule.'),
    );
    if (!agent)
      root.append(
        selectControl(
          'Permission preset',
          [
            ...Object.keys(presets).map((n) => ({ value: n, label: n })),
            { value: 'Custom', label: 'Custom' },
          ],
          activePreset,
          locked,
          (n) => {
            if (presets[n]) set({ ...p.patch, ...presetPatch(n, presets[n], ops) });
          },
        ),
      );
    for (const key of Object.keys(permissionLabels) as Group[]) {
      const r = keyed(el('div', 'permission-edit-row'), key);
      const value = common(drafts.map((d) => d.rules[key]));
      r.append(
        el(
          'span',
          'permission-label',
          permissionLabels[key] + (value === 'mixed' ? ' · Mixed' : ''),
        ),
        segments<Decision | 'mixed'>(
          permissionLabels[key],
          decisions,
          value,
          (v) => {
            if (v !== 'mixed') set({ ...p.patch, rules: { ...p.patch.rules, [key]: v } });
          },
          'permission-' + key,
          display,
        ),
      );
      limits.append(r);
    }
    advanced.append(limits);
    const toolSection = keyed(el('div', 'access-tools'), 'access-tool-list');
    toolSection.append(
      el('h3', 'eyebrow', 'Tool & operation permissions'),
      el('p', 'muted', 'Expand a tool for individual operations. Hard denies take precedence.'),
    );
    const search = keyed(el('input'), 'access-search');
    search.type = 'search';
    search.placeholder = 'Find operation ID, tool, or description';
    search.setAttribute('aria-label', 'Filter operations');
    search.dataset.focus = 'access-search';
    search.value = p.filter;
    search.oninput = (e) => p.search((e.currentTarget as HTMLInputElement).value);
    toolSection.append(search);
    const q = p.filter.trim().toLowerCase();
    for (const tool of [...new Set([...tools, ...ops.map((o) => o.tool)])]) {
      const all = ops.filter((o) => o.tool === tool);
      const visible = all.filter(
        (o) =>
          !q ||
          q === '@all' ||
          (q === '@ask'
            ? effectiveValues(o).includes('ask')
            : q === '@deny'
              ? effectiveValues(o).includes('block')
              : [tool, o.id, o.description].some((v) => v.toLowerCase().includes(q))),
      );
      if (
        q &&
        !visible.length &&
        !tool.includes(q) &&
        !(tool === 'context' && 'workspace.list'.includes(q))
      )
        continue;
      const card = keyed(el('article', 'access-tool-card'), 'tool-' + tool);
      const values = all.flatMap(effectiveValues);
      const state = common(values),
        expanded = p.expanded.get(tool) ?? !!q;
      motionDisclosure(card, expanded);
      const head = button(
        '',
        () => p.toggle(tool, !expanded),
        'access-tool-heading',
        false,
        'tool-' + tool + '-toggle',
      );
      head.append(
        el('strong', '', title(tool)),
        el(
          'span',
          'muted',
          all.length +
            ' operations' +
            (all.some((o) => effectiveValues(o).includes('ask'))
              ? ' · ' + all.filter((o) => effectiveValues(o).includes('ask')).length + ' Ask'
              : ''),
        ),
        pill(all.length ? display(state) : tool === 'discover' ? 'System' : 'Unavailable'),
        el('span', 'motion-chevron'),
      );
      head.setAttribute('aria-expanded', String(expanded));
      card.append(head);
      if (!all.length) {
        card.append(
          el(
            'p',
            'muted',
            tool === 'discover'
              ? 'Discovery is a protected system function: it reveals only authorized scopes and permitted operations. It does not execute an operation.'
              : 'No operations available for this workspace.',
          ),
        );
        toolSection.append(card);
        continue;
      }
      const overrides = common(drafts.map((d) => d.toolRules[tool] || 'inherit'));
      card.append(
        segments<OperationRule | 'mixed'>(
          title(tool) + ' group',
          allRules,
          overrides,
          (v) => {
            if (v !== 'mixed')
              set({
                ...p.patch,
                tools: { ...p.patch.tools, [tool]: v },
                operations: {
                  ...p.patch.operations,
                  ...Object.fromEntries(all.map((o) => [o.id, 'inherit'])),
                },
              });
          },
          'tool-' + tool,
          display,
        ),
      );
      if (expanded && tool === 'context')
        card.append(
          el('p', 'muted', 'workspace.list · System · Lists only authorized workspace IDs.'),
        );
      if (expanded)
        for (const op of visible) {
          const item = keyed(el('div', 'access-operation'), op.id);
          const value = common(drafts.map((d) => d.overrides[op.id] || 'inherit'));
          const effective = common(effectiveValues(op));
          const reasons = [
            ...new Set(
              drafts.flatMap((d, i) => {
                const actual = catalogs[i].find((o) => o.id === op.id);
                return actual &&
                  grantDecision(catalogs[i], d, shellFor(i), op.id, turboFor(i)) !== 'allow'
                  ? [permissionReason(actual, d, shellFor(i), catalogs[i], turboFor(i))]
                  : [];
              }),
            ),
          ];
          item.append(
            row(el('strong', '', op.id), pill(display(effective))),
            ...(reasons.length ? [el('p', 'muted', reasons.join(' · '))] : []),
            el('p', 'muted', op.description),
            el(
              'p',
              'muted',
              permissionLabels[op.group] +
                (catalogs.some((c) => c.some((o) => o.id === op.id && o.lockedReview))
                  ? ' · Standalone-folder review required'
                  : op.forceAsk
                    ? ' · Ask by default; explicit Allow enables unattended use'
                    : '') +
                (op.id === 'command.shell' ? ' · Agent shell policy / global Deny' : '') +
                ((operationDependencies[op.id] || []).length
                  ? ' · Also requires: ' + operationDependencies[op.id].join(', ')
                  : ''),
            ),
            segments<OperationRule | 'mixed'>(
              op.id,
              allRules,
              value,
              (v) => {
                if (v !== 'mixed')
                  set({ ...p.patch, operations: { ...p.patch.operations, [op.id]: v } });
              },
              'op-' + op.id,
              display,
            ),
          );
          card.append(item);
        }
      toolSection.append(card);
    }
    if (deviceTools) toolSection.append(...Array.from(deviceTools.children));
    root.append(toolSection);
  }
  if (single && authorized) {
    const saved = selected[0].grant.rememberedCalls || [];
    const approvals = keyed(el('div', 'access-tools'), 'remembered-approvals');
    const approvalsOpen = p.expanded.get('@remembered') ?? false;
    motionDisclosure(approvals, approvalsOpen);
    const approvalsHead = button(
      '',
      () => p.toggle('@remembered', !approvalsOpen),
      'access-tool-heading',
      false,
      'remembered-toggle',
    );
    approvalsHead.setAttribute('aria-expanded', String(approvalsOpen));
    approvalsHead.append(
      el('strong', '', 'Remembered approvals · ' + saved.length),
      el('span', 'motion-chevron'),
    );
    approvals.append(approvalsHead);
    if (approvalsOpen) {
      if (!saved.length) approvals.append(el('p', 'muted', 'No remembered approvals.'));
      for (const key of saved) {
        const [operation, fingerprint] = key.split(':');
        const pending = p.patch.revokeRemembered?.includes(key) === true;
        const approvalRow = motionMark(
          keyed(
            row(
              el('span', '', operation + ' · ' + fingerprint.slice(0, 12)),
              button(
                pending ? 'Undo' : 'Revoke',
                () =>
                  set({
                    ...p.patch,
                    revokeRemembered: pending
                      ? (p.patch.revokeRemembered || []).filter((item) => item !== key)
                      : [...(p.patch.revokeRemembered || []), key],
                  }),
                'small',
                locked,
              ),
            ),
            'remembered-' + key,
          ),
          'arrival',
        );
        approvals.append(approvalRow);
      }
    }
    root.append(approvals);
  }
  if (p.scope !== 'defaults')
    advanced.append(
      el('p', 'muted', 'Global shell default / Deny ceiling: ' + display(m.shell)),
      button(
        'Configure global shell default',
        () => p.select('defaults', '*'),
        'secondary',
        locked || dirty,
        'access-global-shell',
      ),
    );
  if (p.scope === 'defaults') {
    const shell = keyed(el('div', 'permission-edit-row'), 'shell');
    shell.append(
      el('span', 'permission-label', 'Default shell execution (Deny blocks all agents)'),
      segments(
        'Shell execution',
        decisions,
        p.patch.shell || m.shell,
        (v) => set({ ...p.patch, shell: v }),
        'permission-shell',
        display,
      ),
      el(
        'p',
        'muted',
        'Inherit uses this default. Individual shell settings may override Ask or Allow, but global Deny always blocks. Shell commands run with your OS privileges.',
      ),
    );
    advanced.append(shell);
  }
  if (!canEdit && deviceTools && deviceTools.childElementCount) root.append(deviceTools);
  if (advancedOpen) advancedPanel.append(advanced);
  root.append(advancedPanel);
  if (stale && dirty)
    root.append(el('p', 'error', 'Permissions changed. Reset the draft before saving.'));
  if (dirty)
    root.append(el('p', 'muted', 'Unsaved changes. Reset or save before switching scope.'));
  for (const b of root.querySelectorAll<HTMLButtonElement>('.segment'))
    if (
      locked ||
      (agent?.turbo &&
        !b.closest('[data-key^="device-permission-"]') &&
        !b.dataset.focus?.startsWith('workspace-access'))
    )
      b.disabled = true;
  root.append(
    row(
      button('Reset', p.reset, 'small', p.pending || !dirty, 'permission-reset'),
      button(
        p.pending ? 'Saving...' : 'Save permissions',
        p.save,
        'primary',
        locked || !dirty || stale,
        'permission-save',
      ),
    ),
  );
  return root;
}
