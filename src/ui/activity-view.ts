import type { ActivityDetail, ActivityRecord, Payload } from '../core/activity';
import { motionMark, motionDisclosure, motionValue } from './motion';
import type { Summary, JobCard } from './protocol';
import {
  el,
  button,
  row,
  heading,
  section,
  date,
  duration,
  empty,
  keyed,
  segments,
  glyph,
  type Send,
  type Target,
} from './components';
export interface JobLog {
  id: string;
  state: string;
  exitCode: number | null;
  revision: number;
  text: string;
  dropped: number;
  characters: number;
}
export type Inspection =
  | { kind: 'trace'; id: number; value: ActivityDetail | null }
  | { kind: 'job'; id: string; value: JobLog | null };
export interface ActivityViewState {
  mode: 'calls' | 'jobs';
  status: string;
  filters: { agent: string; workspace: string; tool: string };
  setFilter: (key: 'agent' | 'workspace' | 'tool', value: string) => void;
  filtersOpen: boolean;
  toggleFilters: () => void;
  showDiscovery: boolean;
  toggleDiscovery: () => void;
  selected?: { kind: 'trace' | 'job'; id: string | number };
  inspection?: Inspection;
  detailTab: 'request' | 'response' | 'info';
  setDetailTab: (value: 'request' | 'response' | 'info') => void;
  paused: boolean;
  togglePause: () => void;
  copy: (kind: 'request' | 'response' | 'job', id: string | number) => void;
  wrap: boolean;
  toggleWrap: () => void;
  follow: boolean;
  setFollow: (value: boolean) => void;
  setMode: (mode: 'calls' | 'jobs') => void;
  setStatus: (value: string) => void;
  inspect: (kind: 'trace' | 'job', id: string | number) => void;
  close: () => void;
}
export interface ActivityContext {
  state: Summary;
  send: Send;
  target: Target;
  query: string;
  filter: (value: string) => void;
  activity: ActivityViewState;
}
function activityStatus(status: string) {
  const active = ['running', 'queued', 'awaiting-approval', 'stopping'].includes(status);
  const icon = glyph(
    status === 'ok' || status === 'done'
      ? 'success'
      : active
        ? 'clock'
        : status === 'cancelled'
          ? 'stop'
          : 'activityFailed',
  );
  icon.classList.add('trace-status');
  icon.setAttribute('aria-hidden', 'false');
  icon.setAttribute('role', 'img');
  icon.setAttribute('aria-label', statusName(status));
  icon.title = statusName(status);
  return icon;
}
function toolName(tool: string) {
  return tool === 'browser'
    ? 'BrowserUse'
    : tool === 'computer'
      ? 'ComputerUse'
      : tool.charAt(0).toUpperCase() + tool.slice(1);
}
function toolBadge(tool: string) {
  return el('span', 'trace-tool', toolName(tool));
}
function isDiscovery(r: ActivityRecord) {
  return (
    r.tool === 'discover' ||
    ((r.tool === 'browser' || r.tool === 'computer') && r.operation === 'list')
  );
}
function isActive(status: string) {
  return ['running', 'queued', 'awaiting-approval', 'stopping'].includes(status);
}
function statusName(status: string) {
  return (
    (
      {
        ok: 'Success',
        done: 'Completed',
        running: 'Running',
        queued: 'Queued',
        stopping: 'Stopping',
        'awaiting-approval': 'Awaiting approval',
        error: 'Error',
        denied: 'Denied',
        blocked: 'Blocked',
        cancelled: 'Cancelled',
        timeout: 'Timeout',
        failed: 'Failed',
      } as Record<string, string>
    )[status] || status
  );
}
function time(value: number) {
  return new Date(value).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}
function block(
  label: string,
  p: Payload | undefined,
  key: string,
  copy: () => void,
  wrap: boolean,
) {
  const root = el('section', 'payload-block');
  const top = el('div', 'item-title');
  top.append(
    el('strong', '', label),
    el('span', 'muted', p ? String(p.characters) + ' chars' : 'Pending'),
  );
  if (p) top.append(button('Copy', copy, 'small', false, key + '-copy'));
  root.append(top);
  if (!p) {
    root.append(empty('Waiting for the tool response.'));
    return root;
  }
  const code = el('pre', 'payload-code' + (wrap ? '' : ' nowrap'), p.text);
  code.tabIndex = 0;
  code.dataset.scrollKey = key;
  code.setAttribute('aria-label', label);
  root.append(code);
  if (p.truncated)
    root.append(
      el('p', 'muted', 'Retained preview limit reached; additional characters were not stored.'),
    );
  return root;
}
function matches(r: ActivityRecord, q: string, status: string) {
  return (
    (status === 'all' ||
      (status === 'active'
        ? isActive(r.status)
        : status === 'errors'
          ? r.status !== 'ok' && !isActive(r.status)
          : r.status === status)) &&
    (!q ||
      [
        r.agent,
        r.workspace,
        r.operation,
        r.label || '',
        r.tool || '',
        r.status,
        r.requestPreview || '',
        r.responsePreview || '',
      ].some((v) => v.toLowerCase().includes(q.toLowerCase())))
  );
}
/** Render a keyed trace summary and selected retained payload as text. */
function callCard(r: ActivityRecord, c: ActivityContext) {
  const a = c.activity,
    open = a.selected?.kind === 'trace' && a.selected.id === r.id;
  const item = keyed(
    el(
      'article',
      'trace-card ' + (open ? 'expanded' : '') + (r.status === 'running' ? ' trace-running' : ''),
    ),
    'call-' + r.id,
  );
  motionMark(motionDisclosure(item, open), 'arrival');
  const head = button(
    '',
    () => (open ? a.close() : a.inspect('trace', r.id)),
    'trace-toggle',
    false,
    'trace-' + r.id,
  );
  head.setAttribute('aria-expanded', String(open));
  const top = el('span', 'trace-top');
  top.append(
    activityStatus(r.status),
    el('strong', 'operation-name' + (r.label ? ' task-title' : ''), r.label || r.operation),
    toolBadge(r.tool || 'tool'),
  );
  const meta = el('span', 'trace-meta');
  meta.append(
    el('span', '', time(r.time)),
    el('span', '', r.agent),
    el(
      'span',
      '',
      r.status === 'awaiting-approval'
        ? 'Awaiting approval'
        : r.status === 'queued'
          ? 'Queued'
          : r.status === 'running'
            ? duration(Math.max(0, Date.now() - r.time))
            : duration(r.duration),
    ),
  );
  head.append(top, meta);
  if (
    !open &&
    !['browser', 'computer'].includes(r.tool || '') &&
    (r.requestPreview || r.responsePreview)
  )
    head.append(el('span', 'trace-preview', r.requestPreview || r.responsePreview));
  item.append(head);
  if (open) {
    const detail = el('div', 'trace-detail');
    detail.append(
      row(
        el('span', 'muted', 'Call #' + r.id),
        el(
          'span',
          'muted',
          ['running', 'queued', 'awaiting-approval'].includes(r.status)
            ? 'Awaiting completion'
            : duration(r.duration),
        ),
      ),
    );
    detail.append(
      segments(
        'Call detail',
        ['request', 'response', 'info'] as const,
        a.detailTab,
        a.setDetailTab,
        'call-detail',
        (v) => (v === 'request' ? 'Request' : v === 'response' ? 'Response' : 'Info'),
      ),
    );
    if (a.detailTab === 'info') {
      for (const [k, v] of [
        ['Agent', r.agent],
        ['Workspace', r.workspace],
        ['Tool', toolName(r.tool || 'tool')],
        ['Operation', r.operation],
        ['Purpose', r.label || r.operation],
        ['Purpose source', r.labelSource === 'agent' ? 'Agent-provided' : 'Generated'],
        ['Request ID', r.requestId || 'Unavailable'],
        ['Status', statusName(r.status)],
        ['Started', date(r.time)],
      ])
        detail.append(row(el('span', 'muted', k), el('span', '', v)));
    } else if (!r.hasDetail)
      detail.append(empty('Detailed capture is disabled or this call has no retained payload.'));
    else if (a.inspection?.kind === 'trace' && a.inspection.id === r.id) {
      const v = a.inspection.value;
      if (v) {
        detail.append(
          button(
            a.wrap ? 'Disable wrap' : 'Enable wrap',
            a.toggleWrap,
            'link',
            false,
            'payload-wrap',
          ),
        );
        detail.append(
          block(
            a.detailTab === 'request' ? 'Request arguments' : 'Tool response',
            v[a.detailTab],
            a.detailTab + '-' + r.id,
            () => a.copy(a.detailTab === 'request' ? 'request' : 'response', r.id),
            a.wrap,
          ),
        );
      } else detail.append(empty('This detail is no longer retained.'));
    } else detail.append(el('p', 'loading', 'Loading call details…'));
    if (r.jobId && c.state.jobCards?.some((j) => j.id === r.jobId))
      detail.append(
        button(
          'Open process log',
          () => {
            a.setMode('jobs');
            a.inspect('job', r.jobId!);
          },
          'secondary',
        ),
      );
    const reveal = el('div', 'trace-reveal');
    reveal.append(detail);
    item.append(reveal);
  }
  return item;
}
/** Render bounded process output and follow controls using a stable console identity. */
function jobCard(j: JobCard, c: ActivityContext) {
  const a = c.activity,
    open = a.selected?.kind === 'job' && a.selected.id === j.id;
  const item = keyed(
    el(
      'article',
      'trace-card job-card ' +
        (open ? 'expanded' : '') +
        (j.state === 'running' ? ' trace-running' : ''),
    ),
    'job-' + j.id,
  );
  motionMark(motionDisclosure(item, open), 'arrival');
  const header = button(
    '',
    () => (open ? a.close() : a.inspect('job', j.id)),
    'trace-toggle',
    false,
    'job-' + j.id,
  );
  header.setAttribute('aria-expanded', String(open));
  const top = el('span', 'trace-top');
  top.append(
    activityStatus(j.state),
    el(
      'strong',
      'operation-name' + (j.taskLabel ? ' task-title' : ''),
      j.taskLabel || j.label || 'Command job',
    ),
    toolBadge('process'),
  );
  const meta = el('span', 'trace-meta');
  meta.append(
    el('span', '', j.owner),
    el('span', '', time(j.started)),
    ...(j.state === 'running' || j.state === 'stopping'
      ? [el('span', '', duration(Math.max(0, Date.now() - j.started)))]
      : []),
    el(
      'span',
      '',
      j.exitCode === null ? String(j.characters || 0) + ' chars' : 'Exit ' + j.exitCode,
    ),
  );
  header.append(top, meta);
  if (j.taskLabel && j.label) header.append(el('span', 'trace-preview', j.label));
  item.append(header);
  if (open) {
    const details = el('div', 'trace-detail');
    const controls = el('div', 'console-toolbar');
    controls.append(
      el('strong', '', 'Process output'),
      button(
        a.follow ? 'Following' : 'Follow output',
        () => a.setFollow(!a.follow),
        'small',
        false,
        'follow-output',
      ),
    );
    controls.append(
      button('Copy', () => a.copy('job', j.id), 'small', false, 'copy-job'),
      button(a.wrap ? 'Disable wrap' : 'Enable wrap', a.toggleWrap, 'small', false, 'job-wrap'),
    );
    details.append(controls);
    if (a.inspection?.kind === 'job' && a.inspection.id === j.id) {
      const v = a.inspection.value;
      if (v) {
        if (v.dropped)
          details.append(
            el(
              'p',
              'muted',
              'Showing latest output; ' + v.dropped + ' earlier characters omitted.',
            ),
          );
        const pre = el(
          'pre',
          'process-console' + (a.wrap ? '' : ' nowrap'),
          v.text || 'Waiting for process output…',
        );
        pre.dataset.scrollKey = 'job-log-' + j.id;
        pre.dataset.follow = String(a.follow);
        pre.tabIndex = 0;
        pre.setAttribute('aria-label', 'Process output');
        details.append(pre);
      } else details.append(empty('Job output is no longer retained.'));
    } else details.append(el('p', 'loading', 'Loading process output…'));
    const origin = j.requestId && c.state.records?.find((r) => r.requestId === j.requestId);
    if (origin)
      details.append(
        button(
          'View originating call',
          () => {
            a.setMode('calls');
            a.inspect('trace', origin.id);
          },
          'secondary',
        ),
      );
    if (j.state === 'running')
      details.append(
        button(
          'Stop process',
          () => c.target('jobStop', j.id),
          'small destructive',
          false,
          j.id + 'stop',
        ),
      );
    const reveal = el('div', 'trace-reveal');
    reveal.append(details);
    item.append(reveal);
  }
  return item;
}
/** Compose the filtered call or process list from local snapshots. */
export function activityView(c: ActivityContext) {
  const root = el('div', 'stack activity-view'),
    s = c.state,
    a = c.activity;
  const calls = s.records || [],
    jobs = s.jobCards || [],
    running = calls.filter((r) => isActive(r.status)).length;
  root.append(
    row(
      heading('Activity'),
      button(a.paused ? 'Resume feed' : 'Pause feed', a.togglePause, 'small', false, 'pause-feed'),
    ),
  );
  const totals = el('div', 'activity-totals');
  for (const [v, l] of [
    [s.totalCalls ?? calls.length, 'Calls'],
    [running, 'Active'],
    [jobs.filter((j) => j.state === 'running').length, 'Processes'],
  ]) {
    const n = keyed(el('div', 'activity-total'), 'total-' + l);
    n.append(motionValue(el('strong', '', String(v))), el('span', 'muted', String(l)));
    totals.append(n);
  }
  root.append(totals);
  const tabs = el('div', 'activity-tabs');
  for (const [mode, label] of [
    ['calls', 'Tool calls'],
    ['jobs', 'Processes'],
  ] as const) {
    const b = button(label, () => a.setMode(mode), 'segment', false, 'activity-mode-' + mode);
    b.setAttribute('aria-pressed', String(a.mode === mode));
    tabs.append(b);
  }
  root.append(tabs);
  const search = el('input');
  search.type = 'search';
  search.placeholder =
    a.mode === 'calls' ? 'Filter task, tool, agent…' : 'Filter task, process, agent…';
  search.setAttribute('aria-label', 'Filter activity');
  search.dataset.focus = 'activity-search';
  search.value = c.query;
  search.oninput = (e) => c.filter((e.currentTarget as HTMLInputElement).value);
  root.append(search);
  if (a.mode === 'calls') {
    const filter = el('select', 'activity-filter');
    filter.setAttribute('aria-label', 'Call status');
    filter.dataset.focus = 'call-status';
    for (const [v, l] of [
      ['all', 'All statuses'],
      ['active', 'Queued / running / approval'],
      ['awaiting-approval', 'Awaiting approval'],
      ['ok', 'Successful'],
      ['errors', 'Failed / denied / cancelled'],
    ]) {
      const o = el('option', '', l);
      o.value = v;
      filter.append(o);
    }
    filter.value = a.status;
    filter.onchange = (e) => a.setStatus((e.currentTarget as HTMLSelectElement).value);
    const filterRow = el('div', 'activity-filter-row');
    const count = Object.values(a.filters).filter(Boolean).length + Number(a.showDiscovery);
    const filterToggle = button(
      'Filters' + (count ? ' (' + count + ')' : ''),
      a.toggleFilters,
      'small',
      false,
      'activity-filters-toggle',
    );
    filterToggle.setAttribute('aria-expanded', String(a.filtersOpen));
    filterRow.append(filter, filterToggle);
    root.append(filterRow);
    const filters = el('div', 'activity-dimensions');
    for (const [key, values] of [
      ['agent', calls.map((r) => r.agent)],
      ['workspace', calls.map((r) => r.workspace)],
      ['tool', calls.map((r) => r.tool || 'tool')],
    ] as const) {
      const select = el('select', 'activity-filter');
      select.setAttribute('aria-label', 'Filter by ' + key);
      select.dataset.focus = 'activity-' + key;
      for (const value of [...new Set(['', ...values, a.filters[key]])].sort()) {
        const option = el(
          'option',
          '',
          value ? (key === 'tool' ? toolName(value) : value) : 'All ' + key + 's',
        );
        option.value = value;
        select.append(option);
      }
      select.value = a.filters[key];
      select.onchange = (e) => a.setFilter(key, (e.currentTarget as HTMLSelectElement).value);
      filters.append(select);
    }
    if (a.filtersOpen) {
      const advanced = el('div', 'stack activity-advanced');
      advanced.append(filters);
      const discovery = button(
        a.showDiscovery ? 'Hide discovery calls' : 'Show discovery calls',
        a.toggleDiscovery,
        'small',
        false,
        'activity-discovery-toggle',
      );
      discovery.setAttribute('aria-pressed', String(a.showDiscovery));
      advanced.append(discovery);
      root.append(advanced);
    }
    const filtered = calls.filter(
      (r) =>
        (a.showDiscovery ||
          !isDiscovery(r) ||
          (r.status !== 'ok' && !isActive(r.status)) ||
          !!c.query) &&
        matches(r, c.query, a.status) &&
        (!a.filters.agent || r.agent === a.filters.agent) &&
        (!a.filters.workspace || r.workspace === a.filters.workspace) &&
        (!a.filters.tool || (r.tool || 'tool') === a.filters.tool),
    );
    const toolbar = el('div', 'item-title');
    toolbar.append(
      el('span', 'muted', filtered.length + ' shown · ' + calls.length + ' retained'),
      button(
        s.captureDetails === false ? 'Enable details' : 'Disable details',
        () => c.send('toggleCapture'),
        'link',
        false,
        'capture-toggle',
      ),
    );
    root.append(toolbar);
    if (s.captureDetails !== false)
      root.append(
        el('p', 'muted privacy-note', 'Session-only details · device content not retained.'),
      );
    const list = el('div', 'event-list');
    for (const r of filtered) list.append(callCard(r, c));
    if (!filtered.length) list.append(empty('No matching tool calls.'));
    root.append(
      list,
      row(
        button(
          'Clear history',
          () => c.send('clearActivity'),
          'small destructive',
          false,
          'clear-history',
        ),
        button('Output log', () => c.send('output'), 'small'),
      ),
    );
  } else {
    const filtered = jobs
      .slice()
      .reverse()
      .sort(
        (a, b) =>
          Number(b.state === 'running' || b.state === 'stopping') -
          Number(a.state === 'running' || a.state === 'stopping'),
      )
      .filter(
        (j) =>
          !c.query ||
          [j.owner, j.taskLabel || '', j.label || '', j.state].some((v) =>
            v.toLowerCase().includes(c.query.toLowerCase()),
          ),
      );
    root.append(
      el('p', 'muted', filtered.length + ' tracked processes · stdout and stderr combined'),
    );
    for (const j of filtered) root.append(jobCard(j, c));
    if (!filtered.length) root.append(empty('No tracked command processes.'));
  }
  return root;
}
