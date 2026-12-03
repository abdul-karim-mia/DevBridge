import { activityView, type ActivityViewState } from './activity-view';
import { motionMark, motionDisclosure, motionValue } from './motion';
import type { Summary, AgentCard } from './protocol';
import { accessEditor, type AccessEditor } from './access-view';
import { dirtyPatch } from '../core/access-model';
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
  type Send,
  type Target,
} from './components';
export type Page = 'Home' | 'Agents' | 'Access' | 'Activity' | 'Project' | 'Settings';
export const pages: Page[] = ['Home', 'Agents', 'Access', 'Activity', 'Project', 'Settings'];
type Context = {
  state: Summary;
  send: Send;
  target: Target;
  navigate: (page: Page) => void;
  query: string;
  filter: (value: string) => void;
  activity: ActivityViewState;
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
        : a.lastSeen && Date.now() - a.lastSeen < 60000
          ? 'Recent activity'
          : 'Ready';
  const identity = el('span', 'agent-identity');
  const avatar = el('span', 'agent-avatar');
  avatar.append(clientGlyph(a.name));
  identity.append(avatar, el('strong', '', a.name));
  name.append(
    identity,
    pill(
      status,
      a.paused
        ? 'neutral'
        : status === 'Recent activity'
          ? 'good'
          : status === 'Ready'
            ? 'neutral'
            : 'warn',
    ),
  );
  card.append(
    name,
    ...(a.turbo ? [pill('Turbo Mode', 'warn')] : []),
    el(
      'p',
      'muted',
      a.mode + ' · ' + a.roots.length + ' workspace' + (a.roots.length === 1 ? '' : 's'),
    ),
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
  top.append(
    provider,
    pill(
      s.status,
      s.status === 'Online'
        ? 'good'
        : s.status === 'Degraded' || s.status === 'Failed'
          ? 'warn'
          : 'neutral',
    ),
  );
  card.append(top, el('p', 'muted', s.transport));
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
  if (!enabled.length) return panel;
  if (!status || c.access.scope === 'defaults') {
    for (const engine of enabled) {
      const label = engine === 'browser' ? 'BrowserUse' : 'ComputerUse';
      const filter = c.access.filter.trim().toLowerCase();
      if (
        filter &&
        filter !== '@all' &&
        filter !== '@deny' &&
        !label.toLowerCase().includes(filter)
      )
        continue;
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
    (a) => a.expires > Date.now() && (c.access.scope === 'all' || c.access.scope === a.id),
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
      const controls = segments(
        label + ' · ' + agent.name,
        choices,
        rule,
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
        agent.id + '-' + engine,
        display,
      );
      for (const b of controls.querySelectorAll<HTMLButtonElement>('button')) {
        b.disabled = locked || (ownerConflict && !b.dataset.focus?.endsWith('-block'));
      }
      const key = 'device-' + agent.id + '-' + engine;
      const operations = status.operations?.[engine] || [];
      const filter = c.access.filter.trim().toLowerCase();
      const rules = permissions?.overrides?.[engine] || {};
      const effective = (name: string) => (policy === 'block' ? 'block' : rules[name] || policy);
      const visible = operations.filter(
        (name) =>
          !filter ||
          filter === '@all' ||
          (filter === '@ask'
            ? effective(name) === 'ask'
            : filter === '@deny'
              ? effective(name) === 'block'
              : (label + ' ' + name).toLowerCase().includes(filter)),
      );
      if (filter && !visible.length) continue;
      const expanded = c.access.expanded.get(key) ?? !!filter;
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
        el(
          'strong',
          preparing ? 'motion-shimmer' : '',
          label + (c.access.scope === 'all' ? ' · ' + agent.name : ''),
        ),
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
          const opControls = segments(
            name,
            values,
            rules[name] || 'inherit',
            (v) => {
              if (!locked && policy !== 'block')
                c.target('agentDeviceOperation', agent.id + ':' + engine + ':' + name + ':' + v);
            },
            key + '-' + name,
            (v) => (v === 'inherit' ? 'Inherit' : display(v)),
          );
          for (const b of opControls.querySelectorAll<HTMLButtonElement>('button'))
            b.disabled = locked || policy === 'block';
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
    ['permissions', 'workspaces'] as const,
    c.access.tab,
    c.access.setTab,
    'access-tabs',
    (v) => (v === 'permissions' ? 'Permissions' : 'Workspaces'),
  );
  for (const b of tabs.querySelectorAll('button')) b.classList.add('access-tab');
  root.append(tabs);
  if (c.access.tab === 'permissions') {
    root.append(accessEditor(s, c.access, automationControls(c)));
    return root;
  }
  const ws = section('Workspaces');
  for (const w of s.workspaces) {
    const item = el('div', 'workspace-row');
    const label = el('span', 'workspace-label');
    label.append(glyph('folder'), el('strong', '', w.name));
    item.append(label, pill(w.kind));
    ws.append(item);
  }
  if (!s.workspaces.length) ws.append(empty('No workspace open.'));
  ws.append(
    button('Manage workspaces', () => c.send('workspaces'), 'secondary', !s.connected || s.busy),
    row(
      button('Project notes', () => c.send('notes'), 'small', !s.connected),
      button('Share window', () => c.send('share'), 'small', !s.connected),
    ),
  );
  root.append(ws);
  return root;
}
function project(c: Context) {
  const s = c.state,
    root = el('div', 'stack');
  root.append(
    pageTitle('Project', 'Shared workspace memory and agent handoffs.', 'Developer intelligence'),
  );
  if (!s.projects?.length) {
    root.append(empty('Open a trusted workspace to view project memory.'));
    return root;
  }
  const actions = section('Manage project');
  actions.append(
    nav(
      'Shared memory',
      'Summary, objective, architecture, conventions and handoff',
      () => c.send('projectMemory'),
      s.busy,
    ),
    nav('Tasks', 'Create or update shared tasks', () => c.send('projectTask'), s.busy),
    nav('Decisions', 'Record architecture decisions', () => c.send('projectDecision'), s.busy),
    nav(
      'Archive',
      'Archive or restore tasks and decisions',
      () => c.send('projectArchive'),
      s.busy,
    ),
    nav('Legacy notes', 'Existing free-form project notes', () => c.send('notes'), s.busy),
  );
  root.append(actions);
  for (const p of s.projects) {
    const card = motionMark(keyed(section(p.name), 'project-' + p.id), 'arrival');
    if (p.error) {
      card.append(el('p', 'muted', p.error));
      root.append(card);
      continue;
    }
    card.append(
      detail('Revision', String(p.revision || 0)),
      detail('Tasks', String(p.taskCount || 0)),
      detail('Decisions', String(p.decisionCount || 0)),
      detail('Archived', String(p.archivedCount || 0)),
    );
    for (const [label, value] of [
      ['Summary', p.summary],
      ['Objective', p.objective],
      ['Handoff', p.handoff],
    ])
      if (value) card.append(el('h3', 'eyebrow', label), el('p', 'project-text', value));
    for (const task of p.tasks || []) {
      const r = motionMark(keyed(el('div', 'item-title'), 'task-' + task.id), 'arrival');
      r.append(
        el('strong', '', task.title),
        pill(
          task.status === 'in_progress'
            ? 'In progress'
            : task.status === 'done'
              ? 'Done'
              : 'Pending',
          task.status === 'done' ? 'good' : 'neutral',
        ),
      );
      card.append(r);
    }
    for (const decision of p.decisions || []) {
      const item = motionMark(keyed(el('div', 'stack'), 'decision-' + decision.id), 'arrival');
      item.append(
        el('strong', '', decision.title),
        el('p', 'muted project-text', decision.reason.slice(0, 300)),
      );
      card.append(item);
    }
    root.append(card);
  }
  return root;
}
function settings(c: Context) {
  const s = c.state,
    root = el('div', 'stack');
  root.append(pageTitle('Settings', 'Configure the gateway and local controls.', 'Preferences'));
  const network = section('Connection');
  network.append(
    detail('Provider', s.provider),
    detail('Transport', s.transport),
    nav(
      'Connection setup',
      'Provider, protocol and executable configuration',
      () => c.send('provider'),
      s.connected || s.busy,
    ),
  );
  if (s.connected) network.append(el('p', 'muted', 'Disconnect to change provider settings.'));
  network.append(row(button('DevBridge setup guide', () => c.send('projectGuide'), 'small')));
  if (s.provider === 'ngrok')
    network.append(
      row(
        button('Get Authtoken', () => c.send('ngrokToken'), 'small'),
        button('Get HTTPS domain', () => c.send('ngrokDomains'), 'small'),
      ),
    );
  if (s.provider.startsWith('Cloudflare'))
    network.append(
      row(
        button('Cloudflare dashboard', () => c.send('cloudflareDashboard'), 'small'),
        button('Named tunnel guide', () => c.send('cloudflareSetup'), 'small'),
      ),
    );
  root.append(network);
  const runtime = section('Runtime');
  if (s.runtime) {
    runtime.append(
      detail('Performance', s.runtime.performance),
      detail('Default lifetime', s.runtime.sessionHours + ' h'),
      detail('Response limit', String(s.runtime.maxOutputChars)),
      detail('Stable tunnel recovery', s.runtime.autoReconnect ? 'On' : 'Off'),
      detail('Command environment', s.runtime.executionEnvironment || 'Inherited'),
    );
  }
  runtime.append(
    nav(
      'Performance & privacy',
      'Request limits, recovery and credential lifetime',
      () => c.send('settings'),
      s.busy,
    ),
  );
  root.append(runtime);
  const devices = section('Device tools');
  for (const engine of ['browser', 'computer'] as const) {
    const enabled = s.deviceFeatures?.[engine] === true;
    const label = engine === 'browser' ? 'BrowserUse' : 'ComputerUse';
    const control = button(
      '',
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
      'device-switch',
      !s.deviceFeatures?.supported || s.busy || !!s.uiBusy,
      'device-feature-' + engine,
    );
    control.setAttribute('role', 'switch');
    control.setAttribute('aria-checked', String(enabled));
    control.setAttribute('aria-label', 'Enable ' + label);
    const track = el('span', 'device-switch-track');
    track.append(el('span', 'device-switch-thumb'));
    control.append(el('strong', '', label), track);
    devices.append(control);
  }
  devices.append(
    el(
      'p',
      'muted',
      'Enabled tools appear in Access. Agent grants are separate and engines are prepared on first authorization. Permissions are saved per agent. Turning a tool off revokes its grants and sessions.',
    ),
  );
  root.append(devices);
  const privacy = section('Diagnostics');
  privacy.append(
    detail('Tool detail capture', s.captureDetails === false ? 'Off' : 'On (session only)'),
    nav(
      s.captureDetails === false ? 'Enable detail capture' : 'Disable detail capture',
      'Control retained request and response previews',
      () => c.send('toggleCapture'),
    ),
    nav('Local output', 'Connection diagnostics and audit log', () => c.send('output')),
    detail('Persistent metadata audit', s.persistAudit ? 'On' : 'Off'),
    nav('Saved audit history', String(s.savedAuditCount || 0) + ' records · copy or clear', () =>
      c.send('savedAudit'),
    ),
    nav('Open in editor', 'Use a wider control-center panel', () => c.send('openEditor')),
    nav(
      'Reset workspace data',
      'Revoke saved credentials and clear this workspace’s DevBridge data',
      () => c.send('resetWorkspace'),
      s.connected || s.busy || s.joined,
    ),
  );
  root.append(
    privacy,
    el(
      'p',
      'muted',
      'Remote access is explicit. Disconnect stops the gateway; saved credentials remain valid after reconnect.',
    ),
  );
  return root;
}
/** Select one of the five local control-center pages. */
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
