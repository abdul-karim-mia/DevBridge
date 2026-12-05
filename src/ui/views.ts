import { activityView, type ActivityViewState } from './activity-view';
import { motionMark, motionDisclosure, motionValue } from './motion';
import type { Summary, AgentCard, TargetAction } from './protocol';
import { accessEditor, compactSelect, type AccessEditor } from './access-view';
import { dirtyPatch } from '../core/access-model';
import { clientLabel } from '../core/agent-identity';
import {
  el,
  button,
  section,
  detail,
  heading,
  nav,
  row,
  segments,
  pill,
  date,
  duration,
  empty,
  keyed,
  glyph,
  clientGlyph,
  agentAvatar,
  switchControl,
  settingsGroup,
  type Send,
  type Target,
} from './components';
export type Page = 'Home' | 'Agents' | 'Access' | 'Activity' | 'Project' | 'Settings';
export const pages: Page[] = ['Home', 'Agents', 'Activity', 'Project', 'Access', 'Settings'];
type Context = {
  state: Summary;
  send: Send;
  target: Target;
  navigate: (page: Page) => void;
  query: string;
  filter: (value: string) => void;
  activity: ActivityViewState;
  projectTab: 'overview' | 'tasks' | 'memory' | 'history';
  setProjectTab: (tab: Context['projectTab']) => void;
  access: AccessEditor;
  openAccess: (id: string) => void;
  expandedAgents: Set<string>;
  toggleAgent: (id: string) => void;
};
function pageTitle(title: string, subtitle: string, tag?: string) {
  const h = heading(title, subtitle);
  h.classList.add('page-title');
  if (tag) h.prepend(el('span', 'page-kicker', tag));
  return h;
}
function summaryMetric(value: number | string, label: string) {
  const n = keyed(el('div', 'summary-metric'), 'metric-' + label);
  n.append(motionValue(el('strong', '', String(value))), el('span', 'muted', label));
  return n;
}
/** Keep secondary credential actions collapsed until requested; retain stable agent identity during updates. */
function agentCard(a: AgentCard, c: Context, compact = false) {
  const s = c.state,
    card = keyed(el('article', 'item-card'), 'agent-' + a.id),
    name = el('div', 'item-title');
  motionMark(card, 'arrival');
  const status = a.paused
    ? 'Paused'
    : !s.connected
      ? 'Offline'
      : !a.available
        ? 'No root available'
        : a.workStatus ||
          (a.lastSeen && Date.now() - a.lastSeen < 60000 ? 'Recent activity' : 'Ready');
  const identity = el('span', 'agent-identity');
  const copy = el('span', 'agent-identity-copy');
  copy.append(
    el('strong', '', a.name),
    el(
      'span',
      'muted',
      clientLabel(a.identity) +
        (a.identity?.source === 'oauth' && ['chatgpt', 'claude', 'gemini'].includes(a.identity.type)
          ? ' Web'
          : '') +
        ' · ' +
        a.mode,
    ),
  );
  identity.append(agentAvatar(a), copy);
  name.append(
    identity,
    pill(
      status,
      a.paused
        ? 'neutral'
        : status === 'Recent activity' || status === 'Working'
          ? 'good'
          : status === 'Ready' || status === 'Available'
            ? 'neutral'
            : 'warn',
    ),
  );
  card.append(
    name,
    (() => {
      const meta = el('div', 'agent-card-meta');
      meta.append(
        el('span', 'muted', a.roots.length + ' workspace' + (a.roots.length === 1 ? '' : 's')),
      );
      if (a.turbo) meta.append(pill('Turbo Mode', 'warn'));
      return meta;
    })(),
  );
  const records = (s.records || []).filter((r) => r.agentId === a.id);
  const active = records.filter((r) =>
    ['queued', 'running', 'awaiting-approval'].includes(r.status),
  );
  const jobs = (s.jobCards || []).filter(
    (j) => j.ownerId === a.id && (j.state === 'running' || j.state === 'stopping'),
  );
  const task = active[0] || records[0];
  if (jobs.length)
    card.append(
      el('p', 'motion-shimmer', jobs[0].taskLabel || 'Managed process'),
      el('p', 'muted', jobs.length + ' active process' + (jobs.length === 1 ? '' : 'es')),
    );
  if (task)
    card.append(
      el('p', task.status === 'running' ? 'motion-shimmer' : '', task.label || task.operation),
      el(
        'p',
        'muted',
        (active.length ? active.length + ' active · ' : 'Last task · ') + task.operation,
      ),
    );
  const expanded = !compact && c.expandedAgents.has(a.id);
  motionDisclosure(card, expanded);
  if (expanded) {
    const info = el('div', 'card-details');
    info.append(
      detail('Client identity', clientLabel(a.identity)),
      detail(
        'Identity source',
        a.identity?.source === 'oauth'
          ? 'OAuth profile'
          : a.identity?.source === 'mcp'
            ? 'Client-reported'
            : a.identity?.source === 'manual'
              ? 'Local selection'
              : 'Unknown',
      ),
      ...(a.identity?.version ? [detail('Client version', a.identity.version)] : []),
      detail('Expires', a.permanent ? 'Until revoked' : date(a.expires)),
      detail('Last operation', date(a.lastSeen)),
      detail('Available roots', a.available + ' / ' + a.roots.length),
      detail('Shell policy', a.shellPermission || 'Inherit'),
      detail('Shell in Turbo', a.turboShell ? 'On' : 'Off'),
      ...(['browser', 'computer'] as const).map((engine) => {
        const policy = s.automation?.agents?.find((item) => item.id === a.id)?.[engine] || 'block';
        return detail(
          engine === 'browser' ? 'BrowserUse' : 'ComputerUse',
          policy === 'block' ? 'Deny' : policy === 'allow' ? 'Allow' : 'Ask',
        );
      }),
      detail(
        'Recent calls',
        records.length + ' · ' + records.filter((r) => r.status === 'ok').length + ' successful',
      ),
      detail(
        'Pending approvals',
        String(active.filter((r) => r.status === 'awaiting-approval').length),
      ),
    );
    card.append(info);
    const roots = el('div', 'root-chips');
    for (const root of a.roots) roots.append(el('span', 'root-chip', root));
    card.append(roots);
  }
  if (!compact) {
    const more = button(
      expanded ? 'Less' : 'More actions',
      () => c.toggleAgent(a.id),
      'small',
      false,
      a.id + 'more',
    );
    more.setAttribute('aria-expanded', String(expanded));
    more.classList.add('agent-more');
    card.append(
      row(
        button(
          a.paused ? 'Resume' : 'Pause',
          () => c.target('agentPause', a.id),
          'small',
          s.busy,
          a.id + 'pause',
        ),
        button('Permissions', () => c.openAccess(a.id), 'small', false, a.id + 'rules'),
        more,
      ),
    );
    if (expanded)
      card.append(
        row(
          button(
            'Edit identity',
            () => c.target('agentIdentity', a.id),
            'small',
            s.busy,
            a.id + 'identity',
          ),
          button(
            'Expiration',
            () => c.target('agentExpiry', a.id),
            'small',
            s.busy,
            a.id + 'expiry',
          ),
        ),
        row(
          ...(a.mode === 'OAuth'
            ? []
            : [
                button(
                  'Rotate',
                  () => c.target('agentRotate', a.id),
                  'small',
                  !s.connected || s.busy,
                  a.id + 'rotate',
                ),
              ]),
          button(
            'Revoke',
            () => c.target('agentRevoke', a.id),
            'small destructive',
            s.busy,
            a.id + 'revoke',
          ),
        ),
      );
  }
  return card;
}
function connection(c: Context) {
  const s = c.state,
    card = el('section', 'connection-card');
  const top = el('div', 'item-title');
  motionDisclosure(card, s.busy && s.connection?.phase === 'connecting');
  const provider = el('span', 'provider-identity');
  provider.append(
    s.joined ? glyph('plug') : clientGlyph(s.provider),
    el('strong', '', s.joined ? 'Shared gateway' : s.provider),
  );
  top.append(provider, el('span', 'muted', s.connected ? s.transport : 'Gateway'));
  card.append(top);
  if (s.status === 'Stopping') {
    card.append(el('p', 'muted', 'Waiting for the previous tunnel to exit.'));
  } else if (s.busy && s.connection?.phase === 'connecting') {
    const steps = el('ol', 'steps');
    s.connection.steps.forEach((step, i) => {
      const li = el(
        'li',
        i < s.connection!.step ? 'complete' : i === s.connection!.step ? 'current' : '',
        step,
      );
      keyed(li, 'connection-step-' + i);
      steps.append(li);
    });
    card.append(steps);
    if (s.connection.detail) card.append(el('p', 'muted', s.connection.detail));
    card.append(
      button('Cancel connection', () => c.send('disconnect'), 'secondary', false, 'disconnect'),
    );
  } else if (s.busy) {
    card.append(
      el('p', 'muted', s.connection?.detail || 'Preparing shared gateway'),
      button('Cancel', () => c.send('disconnect')),
    );
  } else if (s.joined) card.append(button('Leave gateway', () => c.send('disconnect')));
  else if (s.connected) {
    card.append(el('code', 'endpoint', s.endpoint));
    if (s.connection?.checkedAt)
      card.append(
        el('p', 'muted', 'Checked ' + date(s.connection.checkedAt) + ' · ' + s.connection.detail),
      );
    card.append(
      row(
        button('Copy endpoint', () => c.send('copyEndpoint'), 'small', false, 'copy'),
        button('Restart', () => c.send('restart'), 'small', false, 'restart'),
        button('Disconnect', () => c.send('disconnect'), 'small', false, 'disconnect'),
      ),
    );
  } else {
    card.append(
      button('Connect gateway', () => c.send('connect'), 'primary', false, 'connect'),
      row(
        button('Configure', () => c.send('provider'), 'small'),
        button('Join window', () => c.send('join'), 'small'),
      ),
    );
  }
  return card;
}
function metrics(s: Summary) {
  const m = el('div', 'metrics');
  for (const [name, value] of [
    [
      'Ready credentials',
      s.connected ? (s.agentCards || []).filter((a) => !a.paused && a.available > 0).length : 0,
    ],
    ['Requests', s.activeRequests],
    ['Queue', s.queuedRequests],
    ['Jobs', s.jobs],
  ] as const) {
    const item = keyed(el('div', 'metric'), 'metric-' + name);
    item.append(motionValue(el('strong', '', String(value))), el('span', 'muted', name));
    m.append(item);
  }
  return m;
}
function events(c: Context, limit = 100, activeOnly = false) {
  const records = (c.state.records || [])
    .filter((r) => !activeOnly || ['running', 'queued', 'awaiting-approval'].includes(r.status))
    .filter(
      (e) =>
        !c.query ||
        [e.agent, e.workspace, e.operation, e.label || '', e.status].some((v) =>
          v.toLowerCase().includes(c.query.toLowerCase()),
        ),
    )
    .slice(0, limit);
  const list = el('div', 'event-list');
  if (!records.length) {
    list.append(empty('No matching activity.'));
    return list;
  }
  for (const e of records) {
    const item = motionMark(keyed(el('div', 'event-row'), 'event-' + e.id), 'arrival');
    const top = el('div', 'item-title');
    top.append(
      el('strong', e.status === 'running' ? 'motion-shimmer' : '', e.label || e.operation),
      pill(e.status, e.status === 'ok' ? 'good' : 'warn'),
    );
    item.append(
      top,
      el('p', 'muted', e.agent + ' · ' + e.workspace + (e.label ? ' · ' + e.operation : '')),
      el('p', 'muted', date(e.time) + ' · ' + duration(e.duration)),
    );
    list.append(item);
  }
  return list;
}
function home(c: Context) {
  const s = c.state,
    root = el('div', 'stack');
  if (s.setupComplete === false && !s.connected && !s.busy && !s.joined) {
    const welcome = section('Get started');
    welcome.append(
      el(
        'p',
        'muted',
        'Choose a permission preset and connection provider. The gateway stays offline until you explicitly connect.',
      ),
      button('Set up DevBridge', () => c.send('setupWizard'), 'primary'),
    );
    root.append(welcome);
  }
  root.append(connection(c));
  if (s.connected) {
    root.append(
      metrics(s),
      button('+ Connect agent', () => c.send('add'), 'primary', s.busy, 'add'),
    );
  }
  const a = keyed(section('Agents'), 'home-agents');
  for (const card of (s.agentCards || []).slice(0, 3)) a.append(agentCard(card, c, true));
  if (!s.agentCards?.length) a.append(empty('No saved agent credentials.'));
  a.append(button('Manage agents', () => c.navigate('Agents'), 'link'));
  root.append(a);
  const w = keyed(section('Workspaces'), 'home-workspaces');
  for (const ws of s.workspaces) w.append(detail(ws.name, ws.kind));
  if (!s.workspaces.length) w.append(empty('Open a trusted local folder.'));
  w.append(button('Manage access', () => c.navigate('Access'), 'link'));
  root.append(w);
  if (
    (s.records || []).some((r) => ['running', 'queued', 'awaiting-approval'].includes(r.status))
  ) {
    const working = motionMark(keyed(section('Currently working'), 'working'), 'presence');
    working.append(events({ ...c, query: '' }, 4, true));
    root.append(working);
  }
  const act = keyed(section('Recent activity'), 'recent-activity');
  act.append(
    events({ ...c, query: '' }, 3),
    button('All activity', () => c.navigate('Activity'), 'link'),
  );
  root.append(act);
  return root;
}
function agents(c: Context) {
  const s = c.state,
    root = el('div', 'stack');
  root.append(
    pageTitle('Agents', 'Manage client credentials and workspace access.', 'Client access'),
  );
  const summary = el('div', 'activity-totals');
  summary.append(
    summaryMetric(s.agentCards?.length || 0, 'Saved'),
    summaryMetric(
      s.connected ? (s.agentCards || []).filter((a) => !a.paused && a.available > 0).length : 0,
      'Ready',
    ),
    summaryMetric(s.pausedAgents, 'Paused'),
  );
  root.append(summary);
  if (s.connected)
    root.append(button('+ Connect agent', () => c.send('add'), 'primary', s.busy, 'add'));
  for (const a of s.agentCards || []) root.append(agentCard(a, c));
  if (!s.agentCards?.length) root.append(empty('Create an agent credential after connecting.'));
  if (s.agentCards?.length)
    root.append(
      button('Revoke all credentials', () => c.send('revokeAll'), 'danger', s.busy, 'revokeAll'),
    );
  return root;
}
function automationControls(c: Context) {
  const s = c.state;
  const panel = el('div', 'access-tools');
  const status = s.automation;
  const enabled = (['browser', 'computer'] as const).filter((engine) => s.deviceFeatures?.[engine]);
  if (
    !enabled.length ||
    c.access.tab !== 'agents' ||
    c.access.scope === 'all' ||
    c.access.scope === 'defaults'
  )
    return panel;
  if (!status) {
    for (const engine of enabled) {
      const label = engine === 'browser' ? 'BrowserUse' : 'ComputerUse';
      const card = keyed(
        el('article', 'access-tool-card'),
        'device-permission-unassigned-' + engine,
      );
      card.append(
        row(el('strong', '', label), pill('Deny')),
        el(
          'p',
          'muted',
          !status
            ? 'Connect the local gateway to grant access.'
            : 'Select an agent to grant access.',
        ),
      );
      panel.append(card);
    }
    return panel;
  }
  const agents = (s.agentCards || []).filter(
    (a) => a.expires > Date.now() && c.access.scope === a.id,
  );
  if (!agents.length) panel.append(empty('No matching agents.'));
  for (const agent of agents) {
    const permissions = status.agents?.find((a) => a.id === agent.id);
    for (const engine of enabled) {
      const policy = permissions?.[engine] || 'block';
      const rule = permissions?.rules?.[engine] || policy;
      const preparing =
        status.preparing?.agentId === agent.id && status.preparing.engine === engine;
      const label = engine === 'browser' ? 'BrowserUse' : 'ComputerUse';
      const ownerConflict =
        engine === 'computer' &&
        (status.agents || []).some((a) => a.id !== agent.id && a.computer !== 'block');
      const locked =
        !s.connected ||
        agent.paused ||
        s.busy ||
        !!s.uiBusy ||
        !!status.preparing ||
        c.access.pending ||
        dirtyPatch(c.access.patch);
      const choices = ['inherit', 'allow', 'ask', 'block'] as const;
      const display = (v: (typeof choices)[number]) =>
        v === 'inherit' ? 'Inherit' : v === 'allow' ? 'Allow' : v === 'ask' ? 'Ask' : 'Deny';
      const controls = compactSelect(
        'device-rule-' + agent.id + '-' + engine,
        label + ' · ' + agent.name,
        ownerConflict ? ['block'] : choices,
        rule,
        locked,
        (v) => {
          if (locked || v === rule || (ownerConflict && v !== 'block')) return;
          const actions =
            engine === 'browser'
              ? ({
                  inherit: 'agentBrowserInherit',
                  allow: 'agentBrowserAllow',
                  ask: 'agentBrowserAsk',
                  block: 'agentBrowserDeny',
                } as const)
              : ({
                  inherit: 'agentComputerInherit',
                  allow: 'agentComputerAllow',
                  ask: 'agentComputerAsk',
                  block: 'agentComputerDeny',
                } as const);
          c.target(actions[v], agent.id);
        },
        display,
      );
      const key = 'device-' + agent.id + '-' + engine;
      const operations = status.operations?.[engine] || [];
      const rules = permissions?.overrides?.[engine] || {};
      const effective = (name: string) => (policy === 'block' ? 'block' : rules[name] || policy);
      const visible = operations;
      const expanded = c.access.expanded.get(key) ?? false;
      const field = keyed(el('article', 'access-tool-card'), 'device-permission-' + key);
      motionDisclosure(field, expanded);
      const head = button(
        '',
        () => c.access.toggle(key, !expanded),
        'access-tool-heading',
        false,
        key + '-toggle',
      );
      head.setAttribute('aria-expanded', String(expanded));
      head.append(
        el('strong', preparing ? 'motion-shimmer' : '', label),
        el(
          'span',
          'muted',
          operations.length +
            ' operations' +
            (s.connected ? '' : ' · Offline') +
            (rule === 'inherit' ? ' · Inherit' : ''),
        ),
        pill(
          preparing ? 'Preparing…' : display(policy),
          preparing ? 'warn' : policy === 'allow' ? 'good' : 'neutral',
        ),
        el('span', 'motion-chevron'),
      );
      field.append(head, controls);
      if (expanded)
        for (const name of visible) {
          const item = keyed(el('div', 'access-operation'), key + '-' + name);
          const values = ['inherit', 'allow', 'ask', 'block'] as const;
          const opControls = compactSelect(
            key + '-' + name,
            name,
            values,
            rules[name] || 'inherit',
            locked || policy === 'block',
            (v) => {
              if (!locked && policy !== 'block')
                c.target('agentDeviceOperation', agent.id + ':' + engine + ':' + name + ':' + v);
            },
            (v) => display(v),
          );
          item.append(row(el('strong', '', name), pill(display(effective(name)))), opControls);
          field.append(item);
        }
      if (preparing) field.append(el('p', 'muted', 'Preparing engine…'));
      else if (ownerConflict && policy === 'block')
        field.append(el('p', 'muted', 'Desktop assigned to another agent.'));
      panel.append(field);
    }
  }
  return panel;
}
function access(c: Context) {
  const s = c.state,
    root = el('div', 'stack');
  root.append(
    pageTitle('Access', 'Control which folders and operations agents can access.', 'Security'),
  );
  const tabs = segments(
    'Access sections',
    ['agents', 'workspaces', 'defaults'] as const,
    c.access.tab,
    c.access.setTab,
    'access-tabs',
    (v) => ({ agents: 'Agents', workspaces: 'Workspaces', defaults: 'Defaults' })[v],
  );
  const locked = c.access.pending || dirtyPatch(c.access.patch);
  for (const b of tabs.querySelectorAll('button')) {
    b.classList.add('access-tab');
    b.disabled = locked;
  }
  root.append(tabs);
  if (c.access.tab === 'workspaces') {
    const actions = el('div', 'workspace-toolbar');
    const disabled = locked || !s.connected || s.busy || !!s.uiBusy || s.joined;
    const addAction = (
      label: string,
      icon: string,
      action: Parameters<Send>[0],
      unavailable = false,
    ) => {
      const control = button(
        label,
        () => c.send(action),
        'secondary workspace-action icon-button',
        disabled || unavailable,
        action,
      );
      control.prepend(glyph(icon));
      return control;
    };
    const grid = el('div', 'workspace-actions');
    const title = el('div', 'workspace-toolbar-title');
    const total = s.accessModel?.roots.length || 0;
    title.append(el('strong', '', 'Workspaces'), el('span', 'muted', String(total)));
    const share = addAction('', 'plug', 'share');
    share.classList.add('workspace-icon-action');
    share.title = 'Share window';
    share.setAttribute('aria-label', 'Share window');
    title.append(share);
    actions.append(title);
    grid.append(
      addAction('Add open folders', 'add', 'workspaceAddOpen'),
      addAction('Add local folder', 'folder', 'workspaceAddFolder'),
    );
    actions.append(grid);
    root.append(actions);
  }
  root.append(
    accessEditor(
      s,
      c.access,
      c.access.tab === 'agents' && c.access.scope !== 'all' ? automationControls(c) : undefined,
    ),
  );
  return root;
}
function project(c: Context) {
  const s = c.state,
    root = el('div', 'stack project-view');
  root.append(pageTitle('Project', 'Shared context and agent continuity.'));
  const projects = s.projects || [];
  if (s.projectLoading) {
    root.append(empty('Loading project workspaces…'));
    return root;
  }
  if (!projects.length) {
    root.append(empty('Open a trusted workspace to manage project memory.'));
    return root;
  }
  const p = projects.find((x) => x.selected) || projects[0];
  const locked = s.busy || !!s.uiBusy || s.joined;
  root.append(
    compactSelect(
      'project-workspace',
      'Project workspace',
      projects.map((x) => x.id),
      p.id,
      locked,
      (id) =>
        c.target('projectSelect', id + ':' + (projects.find((x) => x.id === id)?.revision || 0)),
      (id) => projects.find((x) => x.id === id)?.name || id,
    ),
  );
  if (p.error) {
    root.append(el('p', 'error', p.error));
    return root;
  }
  const action = (name: TargetAction, label: string, item?: string, style = 'small') =>
    button(
      label,
      () => c.target(name, p.id + ':' + (p.revision || 0) + (item ? ':' + item : '')),
      style,
      locked,
      name + (item ? '-' + item : ''),
    );
  const totals = el('div', 'activity-totals project-totals');
  totals.append(
    summaryMetric(p.taskCount || 0, 'Tasks'),
    summaryMetric(p.decisionCount || 0, 'Decisions'),
    summaryMetric(p.revision || 0, 'Revision'),
  );
  root.append(totals);
  const tabs = segments(
    'Project sections',
    ['overview', 'tasks', 'memory', 'history'] as const,
    c.projectTab,
    c.setProjectTab,
    'project-tabs',
    (v) => ({ overview: 'Overview', tasks: 'Tasks', memory: 'Memory', history: 'History' })[v],
  );
  tabs.classList.add('project-tabs');
  root.append(tabs);
  const textField = (label: string, value?: string) => {
    const box = section(label);
    box.append(value ? el('p', 'project-text', value) : el('p', 'muted', 'Not recorded'));
    return box;
  };
  const taskCard = (task: NonNullable<typeof p.tasks>[number], archived = false) => {
    const card = keyed(el('article', 'project-record'), 'task-' + task.id);
    const head = el('div', 'item-title');
    head.append(
      el('strong', '', task.title),
      pill(
        task.status === 'in_progress' ? 'In progress' : task.status === 'done' ? 'Done' : 'Pending',
        task.status === 'done' ? 'good' : 'neutral',
      ),
    );
    card.append(head);
    if (task.details) card.append(el('p', 'project-text muted', task.details));
    card.append(
      archived
        ? row(
            action('projectRestoreTask', 'Restore', task.id),
            action('projectPurgeTask', 'Delete', task.id, 'small destructive'),
          )
        : row(
            action('projectEditTask', 'Edit', task.id),
            action('projectArchiveTask', 'Archive', task.id),
          ),
    );
    return card;
  };
  const decisionCard = (decision: NonNullable<typeof p.decisions>[number], archived = false) => {
    const card = keyed(el('article', 'project-record'), 'decision-' + decision.id);
    card.append(
      el('strong', '', decision.title),
      el('p', 'muted project-text', decision.reason || 'No reason recorded'),
      el('span', 'muted', date(decision.time)),
    );
    card.append(
      archived
        ? row(
            action('projectRestoreDecision', 'Restore', decision.id),
            action('projectPurgeDecision', 'Delete', decision.id, 'small destructive'),
          )
        : row(
            action('projectEditDecision', 'Edit', decision.id),
            action('projectArchiveDecision', 'Archive', decision.id),
          ),
    );
    return card;
  };
  if (c.projectTab === 'overview') {
    root.append(
      row(
        action('projectEditMemory', 'Edit memory', undefined, 'secondary'),
        action('projectExport', 'Export'),
        action('projectImport', 'Import'),
      ),
    );
    root.append(
      textField('Current objective', p.objective),
      textField('Latest handoff', p.handoff),
      textField('Project summary', p.summary),
    );
    const tasks = section('Task progress');
    const all = p.tasks || [];
    tasks.append(
      detail('Pending', String(all.filter((t) => t.status === 'pending').length)),
      detail('In progress', String(all.filter((t) => t.status === 'in_progress').length)),
      detail('Done', String(all.filter((t) => t.status === 'done').length)),
      button('View tasks', () => c.setProjectTab('tasks'), 'small'),
    );
    root.append(
      tasks,
      el(
        'p',
        'muted',
        'Memory stays local to the hosting VS Code workspace. Agents with appropriate access can read and update it.',
      ),
    );
  } else if (c.projectTab === 'tasks') {
    const tasks = section('Development tasks');
    tasks.append(action('projectEditTask', 'New task', undefined, 'primary'));
    for (const t of p.tasks || []) tasks.append(taskCard(t));
    if (!p.tasks?.length) tasks.append(empty('No tasks yet.'));
    root.append(tasks);
  } else if (c.projectTab === 'memory') {
    root.append(action('projectEditMemory', 'Edit memory', undefined, 'primary'));
    for (const [label, value] of [
      ['Summary', p.summary],
      ['Objective', p.objective],
      ['Architecture', p.architecture],
      ['Conventions', p.conventions],
      ['Known issues', p.knownIssues?.join('\n')],
      ['Handoff', p.handoff],
      ['Additional notes', p.legacyNotes],
    ] as const)
      root.append(textField(label, value));
    const decisions = section('Decisions');
    decisions.append(action('projectEditDecision', 'New decision', undefined, 'secondary'));
    for (const d of p.decisions || []) decisions.append(decisionCard(d));
    if (!p.decisions?.length) decisions.append(empty('No decisions recorded.'));
    root.append(decisions);
  } else {
    const history = section('Revision history');
    for (const event of [...(p.history || [])].reverse()) {
      const card = keyed(el('div', 'project-record'), 'revision-' + event.revision);
      card.append(
        el('strong', '', 'Revision ' + event.revision + ' · ' + event.change),
        el('p', 'muted', event.actor + ' · ' + date(event.time)),
      );
      history.append(card);
    }
    if (!p.history?.length) history.append(empty('No revisions recorded.'));
    const rollback = section('Restore previous memory');
    for (const revision of [...(p.rollbackRevisions || [])].reverse())
      rollback.append(
        row(
          el('span', '', 'Revision ' + revision),
          action('projectRollback', 'Restore', String(revision)),
        ),
      );
    if (!p.rollbackRevisions?.length) rollback.append(empty('No retained snapshots.'));
    const archive = section('Archive · ' + (p.archivedCount || 0));
    for (const t of p.archivedTasks || []) archive.append(taskCard(t, true));
    for (const d of p.archivedDecisions || []) archive.append(decisionCard(d, true));
    if (!p.archivedCount) archive.append(empty('No archived records.'));
    root.append(history, rollback, archive);
  }
  return root;
}
function settings(c: Context) {
  const s = c.state,
    root = el('div', 'stack settings-page');
  root.append(pageTitle('Settings', 'Configure the gateway and local controls.', 'Preferences'));
  const busy = s.busy || !!s.uiBusy;
  const network = settingsGroup('Connection & gateway', 'cloud');
  network.content.append(
    detail('Provider', s.provider),
    detail('Transport', s.transport),
    detail('Automatic recovery', s.runtime?.autoReconnect ? 'On' : 'Off'),
    nav(
      'Connection setup',
      'Provider, protocol and executable configuration',
      () => c.send('provider'),
      s.connected || busy,
    ),
  );
  if (s.connected)
    network.content.append(el('p', 'muted', 'Disconnect to change provider settings.'));
  if (s.provider === 'ngrok')
    network.content.append(
      row(
        button('Get Authtoken', () => c.send('ngrokToken'), 'small'),
        button('Get HTTPS domain', () => c.send('ngrokDomains'), 'small'),
      ),
    );
  if (s.provider.startsWith('Cloudflare'))
    network.content.append(
      row(
        button('Cloudflare dashboard', () => c.send('cloudflareDashboard'), 'small'),
        button('Named tunnel guide', () => c.send('cloudflareSetup'), 'small'),
      ),
    );
  root.append(network.group);
  const runtime = settingsGroup('Runtime & tools', 'gauge');
  if (s.runtime)
    runtime.content.append(
      detail('Performance', s.runtime.performance),
      detail('Default lifetime', s.runtime.sessionHours + ' h'),
      detail('Response limit', String(s.runtime.maxOutputChars)),
      detail('Command environment', s.runtime.executionEnvironment || 'Inherited'),
    );
  runtime.content.append(
    nav(
      'Performance & privacy',
      'Request limits, recovery, audit and credential lifetime',
      () => c.send('settings'),
      busy,
    ),
  );
  for (const engine of ['browser', 'computer'] as const) {
    const enabled = s.deviceFeatures?.[engine] === true,
      label = engine === 'browser' ? 'BrowserUse' : 'ComputerUse',
      available =
        s.deviceFeatures?.supported &&
        (engine === 'browser' || s.deviceFeatures?.computerSupported === true);
    runtime.content.append(
      switchControl(
        label,
        enabled,
        () =>
          c.send(
            engine === 'browser'
              ? enabled
                ? 'browserDisable'
                : 'browserEnable'
              : enabled
                ? 'computerDisable'
                : 'computerEnable',
          ),
        !available || busy,
        'device-feature-' + engine,
        available ? 'Enable ' + label : label + ' unavailable on this build or platform',
        engine === 'browser' ? 'globe' : 'monitor',
      ),
    );
  }
  runtime.content.append(
    el(
      'p',
      'muted',
      'Enabled tools appear in Access. Agent grants remain separate. Turning a tool off revokes its grants and sessions.',
    ),
  );
  root.append(runtime.group);
  const privacy = settingsGroup('Privacy & diagnostics', 'Access');
  privacy.content.append(
    switchControl(
      'Automatic agent avatars',
      s.automaticAvatars !== false,
      () => c.send('toggleAvatars'),
      busy,
      'automatic-avatars',
      'Automatic agent avatars',
      'image',
    ),
    el('p', 'muted', 'Fetch safe public icons for unknown clients. Off uses local branding only.'),
    switchControl(
      'Tool detail capture',
      s.captureDetails !== false,
      () => c.send('toggleCapture'),
      busy,
      'capture-details',
      'Tool detail capture',
    ),
    el('p', 'muted', 'Retain bounded request and response previews for this session.'),
    detail('Persistent metadata audit', s.persistAudit ? 'On' : 'Off'),
    nav('Saved audit history', String(s.savedAuditCount || 0) + ' records · copy or clear', () =>
      c.send('savedAudit'),
    ),
    nav('Local output', 'Connection diagnostics and audit log', () => c.send('output')),
  );
  root.append(privacy.group);
  const about = settingsGroup('About DevBridge', 'devbridge');
  about.content.append(
    detail('Version', s.version || '—'),
    nav('GitHub repository', 'Source code and issue tracker', () => c.send('projectRepository')),
    nav('Documentation', 'DevBridge setup guide', () => c.send('projectGuide')),
    nav('Open in editor', 'Use a wider control-center panel', () => c.send('openEditor')),
  );
  root.append(about.group);
  const danger = settingsGroup('Workspace data', 'delete');
  danger.group.classList.add('settings-danger');
  danger.content.append(
    nav(
      'Reset workspace data',
      'Revoke saved credentials and clear this workspace’s DevBridge data',
      () => c.send('resetWorkspace'),
      s.connected || busy || s.joined,
    ),
  );
  root.append(
    danger.group,
    el(
      'p',
      'muted',
      'Remote access is explicit. Disconnect stops the gateway; saved credentials remain valid after reconnect.',
    ),
  );
  return root;
}
/** Select one of the six local control-center pages. */
export function renderView(page: Page, c: Context) {
  switch (page) {
    case 'Home':
      return home(c);
    case 'Agents':
      return agents(c);
    case 'Access':
      return access(c);
    case 'Activity':
      return activityView(c);
    case 'Project':
      return project(c);
    case 'Settings':
      return settings(c);
  }
}
