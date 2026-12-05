/** Local sidebar renderer. Render trusted form schemas and text-only payloads; authorization remains in the extension host. */
import type { Inspection, ActivityViewState } from './activity-view';
import { el, button, section, heading, keyed, glyph, pill, clientGlyph } from './components';
import { mount } from './reconcile';
import { motionMark, revealField } from './motion';
import { createNotice, visibleNotice, remainingTime, type Notice } from '../core/notifications';
import { notificationView } from './notification-view';
import { setupLinks } from '../core/setup-guide';
import { createPopup, reviewContent, copyControls } from './popup';
import { emptyPatch, dirtyPatch, type AccessPatch } from '../core/access-model';
import { pages, renderView, type Page } from './views';
import type { TargetAction } from './protocol';
import type { Action, Field, FormRequest, Summary, Values, Value } from './protocol';
declare function acquireVsCodeApi(): {
  postMessage: (message: unknown) => void;
  getState?: () => { page?: Page } | undefined;
  setState?: (state: { page: Page }) => void;
};
const api = acquireVsCodeApi();
const app = document.getElementById('app')!;
let initialized = false;
let startupTimer: ReturnType<typeof setTimeout> | undefined;
function requestStartup() {
  if (initialized) return;
  clearTimeout(startupTimer);
  const status = document.getElementById('startup-status');
  const retry = document.getElementById('startup-retry');
  if (status) status.textContent = 'Waiting for extension state…';
  if (retry) retry.hidden = true;
  app.querySelector('.startup')?.classList.remove('startup-stalled');
  api.postMessage({ type: 'ready', page: selected });
  startupTimer = setTimeout(() => {
    if (initialized) return;
    if (status) status.textContent = 'DevBridge is taking longer than expected.';
    if (retry) retry.hidden = false;
    app.querySelector('.startup')?.classList.add('startup-stalled');
  }, 8000);
}
document.getElementById('startup-retry')?.addEventListener('click', requestStartup);
let state: Summary | undefined,
  form: FormRequest | null = null,
  draft: Values = {};
let currentForm = '',
  error: HTMLElement | undefined;
const action = (name: Action) => api.postMessage({ type: 'action', action: name });
const target = (name: TargetAction, id: string) =>
  api.postMessage({ type: 'target', action: name, id });
let selected: Page = pages.includes(api.getState?.()?.page as Page)
    ? api.getState!()!.page!
    : 'Home',
  query = '';
let activityMode: 'calls' | 'jobs' = 'calls',
  callStatus = 'all',
  activityFiltersOpen = false,
  showDiscovery = false,
  frozenTotal: number | undefined,
  frozenJobs: Summary['jobCards'] | undefined,
  frozenAt: number | undefined,
  activityQueries = { calls: '', jobs: '' },
  activityScroll = { calls: 0, jobs: 0 },
  callFilters = { agent: '', workspace: '', tool: '' },
  selectionDetail: ActivityViewState['selected'],
  inspection: Inspection | undefined,
  follow = true,
  wrap = true,
  detailTab: 'request' | 'response' | 'info' = 'response';
let frozen: Summary['records'] | undefined,
  expandedAgents = new Set<string>(),
  localMessage: Notice | undefined,
  submitButton: HTMLButtonElement | undefined,
  formDeadline: HTMLElement | undefined;
let accessScope = '',
  accessRoot = '*',
  accessRevision = '',
  accessPatch: AccessPatch = emptyPatch(),
  accessPending = false,
  accessFilter = '';
const accessExpanded = new Map<string, boolean>();
let accessTab: 'agents' | 'workspaces' | 'defaults' = 'agents';
let projectTab: 'overview' | 'tasks' | 'memory' | 'history' = 'overview';
const dismissedNotices = new Map<string, string>();
let activePopup: HTMLDialogElement | undefined;
let previousFocus: HTMLElement | undefined;
function requestInspection() {
  if (selected !== 'Activity' || form || !selectionDetail || document.hidden) return;
  const item = selectionDetail;
  if (item.kind === 'trace' && state?.captureDetails === false) return;
  if (item.kind === 'trace') api.postMessage({ type: 'inspectDetail', kind: 'trace', id: item.id });
  else api.postMessage({ type: 'inspectJob', id: item.id });
}
function closeInspection() {
  const previous = selectionDetail;
  selectionDetail = undefined;
  inspection = undefined;
  overview();
  window.scrollTo(0, activityScroll[activityMode]);
  if (previous) {
    const focus = [...app.querySelectorAll<HTMLElement>('[data-focus]')].find(
      (n) => n.dataset.focus === previous.kind + '-' + previous.id,
    );
    focus?.focus({ preventScroll: true });
  }
}
function inspect(kind: 'trace' | 'job', id: string | number) {
  if (!selectionDetail) activityScroll[activityMode] = window.scrollY;
  selectionDetail = { kind, id };
  inspection = undefined;
  follow = true;
  detailTab = 'response';
  overview();
  window.scrollTo(0, 0);
  requestInspection();
}
function setActivityMode(mode: 'calls' | 'jobs') {
  if (mode === activityMode) return;
  activityQueries[activityMode] = query;
  if (!selectionDetail) activityScroll[activityMode] = window.scrollY;
  activityMode = mode;
  query = activityQueries[mode];
  selectionDetail = undefined;
  inspection = undefined;
  overview();
  window.scrollTo(0, activityScroll[activityMode]);
}
function navigate(page: Page) {
  if (selected === 'Activity') activityQueries[activityMode] = query;
  selected = page;
  api.setState?.({ page });
  api.postMessage({ type: 'pageChanged', page });
  query = page === 'Activity' ? activityQueries[activityMode] : '';
  selectionDetail = undefined;
  inspection = undefined;
  localMessage = undefined;
  overview();
  window.scrollTo(0, 0);
}
function syncAccess() {
  const m = state?.accessModel;
  if (!m || accessPending || dirtyPatch(accessPatch)) return;
  if (accessTab === 'defaults') {
    accessScope = 'defaults';
    accessRoot = '*';
  } else if (accessScope !== 'all' && !m.agents.some((a) => a.id === accessScope)) {
    accessScope = m.agents[0]?.id || 'defaults';
    accessRoot = '*';
  }
  if (accessRoot !== '*' && !m.roots.some((r) => r.id === accessRoot)) accessRoot = '*';
  accessRevision = m.revision;
}
function resetAccess() {
  accessPatch = emptyPatch();
  accessPending = false;
  syncAccess();
  localMessage = undefined;
  overview();
}
function selectAccess(scope: string, root: string) {
  if (accessPending || dirtyPatch(accessPatch)) return;
  accessScope = scope;
  accessRoot = root;
  accessFilter = '';
  accessExpanded.clear();
  resetAccess();
}
function saveAccess() {
  if (accessPending || !dirtyPatch(accessPatch) || accessRevision !== state?.accessModel?.revision)
    return;
  accessPending = true;
  localMessage = undefined;
  api.postMessage({
    type: 'saveAccess',
    revision: accessRevision,
    scope: accessScope,
    root: accessRoot,
    patch: accessPatch,
  });
  overview();
}
function tickDeadline() {
  if (!formDeadline || !form?.expiresAt) return;
  const seconds = Math.max(0, Math.ceil((form.expiresAt - Date.now()) / 1000));
  formDeadline.textContent =
    seconds === 0
      ? 'Request expired'
      : 'Expires in ' + Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
  if (seconds === 0) {
    if (submitButton) submitButton.disabled = true;
    activePopup?.querySelectorAll<HTMLButtonElement>('footer button').forEach((b) => {
      if (b !== formDeadline) b.disabled = true;
    });
  }
}
setInterval(() => {
  tickDeadline();
  if (
    state &&
    !form &&
    !document.hidden &&
    (state.pairing ||
      (localMessage?.expiresAt !== undefined && localMessage.expiresAt <= Date.now()) ||
      (state.notice?.expiresAt !== undefined && state.notice.expiresAt <= Date.now()))
  ) {
    if (localMessage?.expiresAt !== undefined && localMessage.expiresAt <= Date.now())
      localMessage = undefined;
    if (state.notice?.expiresAt !== undefined && state.notice.expiresAt <= Date.now())
      state = { ...state, notice: undefined };
    overview();
  }
  if (!state || selected !== 'Activity' || form || document.hidden) return;
  if (
    !frozen &&
    (state.records?.some((r) => r.status === 'running') ||
      state.jobCards?.some((j) => j.state === 'running' || j.state === 'stopping'))
  )
    overview();
  if (
    frozen ||
    !selectionDetail ||
    (selectionDetail.kind === 'trace' && state.captureDetails === false)
  )
    return;
  const current = selectionDetail;
  const revision =
    current.kind === 'trace'
      ? state.records?.find((r) => r.id === current.id)?.revision
      : state.jobCards?.find((j) => j.id === current.id)?.revision;
  if (!inspection || inspection.id !== current.id || inspection.value?.revision !== revision)
    requestInspection();
}, 1000);
/** Reconcile keyed nodes and restore the visible scroll anchor during live updates. */
function overview(allowArrivals = false) {
  if (!state) return;
  syncAccess();
  const previous = app.firstElementChild;
  const samePage = previous instanceof HTMLElement && previous.dataset.page === selected;
  const scroll = window.scrollY;
  const anchor =
    samePage && scroll > 0
      ? Array.from(app.querySelectorAll<HTMLElement>('.trace-card')).find(
          (n) => n.getBoundingClientRect().bottom > 40,
        )
      : undefined;
  const anchorTop = anchor?.getBoundingClientRect().top;
  const page = keyed(el('div', 'page'), 'control-center');
  page.dataset.page = selected;
  const header = keyed(el('header', 'top'), 'top');
  const brand = keyed(el('div', 'brand'), 'brand');
  // Presentation only; keep the same icon mounted as live state changes.
  brand.dataset.activity = state.busy
    ? 'connecting'
    : state.status !== 'Online'
      ? 'idle'
      : state.activeRequests > 0
        ? 'working'
        : state.jobs > 0 || state.queuedRequests > 0
          ? 'background'
          : 'idle';
  brand.append(glyph('devbridge'), el('strong', '', 'DevBridge'));
  header.append(
    brand,
    pill(
      state.status,
      state.status === 'Online'
        ? 'good'
        : state.status === 'Degraded' || state.status === 'Failed'
          ? 'warn'
          : 'neutral',
    ),
  );
  page.append(header);
  const tabs = keyed(el('nav', 'tabs'), 'navigation');
  tabs.setAttribute('aria-label', 'Control center views');
  for (const name of pages) {
    const tab = button('', () => navigate(name), 'tab', false, 'tab-' + name);
    tab.append(glyph(name), el('span', 'tab-label', name));
    tab.setAttribute('aria-label', name);
    tab.setAttribute('aria-current', selected === name ? 'page' : 'false');
    tab.onkeydown = (e) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
      e.preventDefault();
      const index = pages.indexOf(name);
      const next =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? pages.length - 1
            : (index + (e.key === 'ArrowRight' ? 1 : -1) + pages.length) % pages.length;
      navigate(pages[next]);
      app.querySelector<HTMLButtonElement>('[data-focus="tab-' + pages[next] + '"]')?.focus();
    };
    tabs.append(tab);
  }
  page.append(tabs);
  const notices = el('div', 'notifications');
  const add = (channel: string, notice: Notice | undefined, actions: HTMLElement[] = []) => {
    if (!visibleNotice(notice, dismissedNotices.get(channel))) return;
    notices.append(
      notificationView(
        { ...notice, id: channel + ':' + notice.id },
        () => {
          dismissedNotices.set(channel, notice.id);
          overview();
        },
        actions,
      ),
    );
  };
  if (state.error) {
    const actions: HTMLElement[] = [];
    if (state.recovery === 'ngrok-auth')
      actions.push(
        button('Configure ngrok', () => action('provider'), 'small'),
        button('Get Authtoken', () => action('ngrokToken'), 'small'),
      );
    else if (state.recovery === 'ngrok-conflict')
      actions.push(
        button('Retry connection', () => action('connect'), 'small', state.busy),
        button('Open ngrok dashboard', () => action('ngrokDashboard'), 'small'),
      );
    else if (state.recovery === 'ngrok-install')
      actions.push(button('Install ngrok', () => action('ngrokDownload'), 'small'));
    else if (state.recovery === 'cloudflare-install')
      actions.push(button('Install cloudflared', () => action('cloudflareDownload'), 'small'));
    else if (state.recovery)
      actions.push(button('Connection setup', () => action('provider'), 'small'));
    add(
      'error',
      {
        id: state.error + ':' + (state.recovery || ''),
        tone: 'error',
        title: state.recovery ? 'Connection needs attention' : 'Action failed',
        message: state.error,
        dismissible: !state.recovery,
      },
      actions,
    );
  } else dismissedNotices.delete('error');
  if (state.pairing)
    add('pairing', {
      id: String(state.pairing.expiresAt),
      tone: 'info',
      title: 'OAuth pairing active',
      message:
        'Connect ' +
        state.pairing.profile +
        ' using OAuth. Expires in ' +
        remainingTime(state.pairing.expiresAt) +
        '.',
      expiresAt: state.pairing.expiresAt,
    });
  else dismissedNotices.delete('pairing');
  add('host', state.notice || undefined);
  add('local', localMessage);
  if (notices.childElementCount) page.append(notices);
  const visibleState = {
    ...state,
    ...(selected === 'Activity' && frozen
      ? { records: frozen, jobCards: frozenJobs, totalCalls: frozenTotal }
      : {}),
  };
  const view = renderView(selected, {
    state: visibleState,
    projectTab,
    setProjectTab: (tab) => {
      projectTab = tab;
      overview();
    },
    send: action,
    target,
    navigate,
    query,
    filter: (value) => {
      query = value;
      overview();
    },
    access: {
      scope: accessScope,
      root: accessRoot,
      revision: accessRevision,
      patch: accessPatch,
      pending: accessPending,
      expanded: accessExpanded,
      filter: accessFilter,
      select: selectAccess,
      change: (patch) => {
        accessPatch = patch;
        overview();
      },
      toggle: (tool, open) => {
        accessExpanded.set(tool, open);
        overview();
      },
      search: (filter) => {
        if (filter !== accessFilter) {
          if (filter === '@all' || (accessFilter === '@all' && !filter)) {
            // Reset tool disclosures, preserving independent advanced settings and approvals.
            for (const key of accessExpanded.keys())
              if (!key.startsWith('@')) accessExpanded.delete(key);
          } else if (filter.trim()) {
            for (const [key, open] of accessExpanded)
              if (!open && !key.startsWith('@')) accessExpanded.delete(key);
          }
        }
        accessFilter = filter;
        overview();
      },
      save: saveAccess,
      reset: resetAccess,
      applyPreset: (id, preset) => target('agentPreset', id + ':' + preset),
      workspaceAction: (id, peer) =>
        target(peer ? 'workspaceDisconnectRoot' : 'workspaceRemoveRoot', id + ':' + accessRevision),
      configureShell: (id, policy) => target('agentShell', id + ':' + policy),
      tab: accessTab,
      setTab: (tab) => {
        if (accessPending || dirtyPatch(accessPatch) || accessTab === tab) return;
        accessTab = tab;
        const id =
          state?.accessModel?.agents.find((a) => a.id === accessScope)?.id ||
          state?.accessModel?.agents[0]?.id ||
          'defaults';
        selectAccess(tab === 'defaults' ? 'defaults' : id, '*');
      },
    },
    openAccess: (id) => {
      if (accessPending || dirtyPatch(accessPatch)) {
        navigate('Access');
        return;
      }
      accessTab = 'agents';
      selectAccess(id, '*');
      navigate('Access');
    },
    expandedAgents,
    toggleAgent: (id) => {
      if (expandedAgents.has(id)) expandedAgents.delete(id);
      else expandedAgents.add(id);
      overview();
    },
    activity: {
      mode: activityMode,
      status: callStatus,
      filters: callFilters,
      filtersOpen: activityFiltersOpen,
      toggleFilters: () => {
        activityFiltersOpen = !activityFiltersOpen;
        overview();
      },
      showDiscovery,
      toggleDiscovery: () => {
        showDiscovery = !showDiscovery;
        overview();
      },
      setFilter: (key, value) => {
        callFilters = { ...callFilters, [key]: value };
        overview();
      },
      selected: selectionDetail,
      inspection,
      follow,
      wrap,
      toggleWrap: () => {
        wrap = !wrap;
        overview();
      },
      detailTab,
      setDetailTab: (value) => {
        detailTab = value;
        overview();
      },
      paused: !!frozen,
      now: frozenAt ?? Date.now(),
      togglePause: () => {
        const resume = !!frozen;
        frozenTotal = resume ? undefined : state?.totalCalls;
        frozenJobs = resume ? undefined : structuredClone(state?.jobCards || []);
        frozenAt = resume ? undefined : Date.now();
        frozen = resume ? undefined : structuredClone(state?.records || []);
        overview(resume);
        if (resume) requestInspection();
      },
      copy: (kind, id) => api.postMessage({ type: 'copyInspection', kind, id }),
      setFollow: (value) => {
        follow = value;
        overview();
      },
      setMode: setActivityMode,
      setStatus: (value) => {
        callStatus = value;
        overview();
      },
      inspect,
      close: closeInspection,
    },
  });
  view.dataset.key = 'view-' + selected;
  motionMark(view, 'page');
  page.append(view);
  if (state.uiBusy) {
    for (const b of view.querySelectorAll<HTMLButtonElement>('button'))
      if (
        !b.closest('.trace-toggle') &&
        !b.classList.contains('segment') &&
        !b.classList.contains('access-tool-heading') &&
        !b.classList.contains('access-tab') &&
        b.dataset.focus !== 'disconnect' &&
        b.dataset.focus !== 'pause-feed' &&
        b.dataset.focus !== 'activity-back' &&
        b.dataset.focus !== 'activity-filters-toggle' &&
        b.dataset.focus !== 'activity-discovery-toggle'
      )
        b.disabled = true;
  }
  page.append(keyed(el('footer', 'muted', 'Local-first | No telemetry'), 'footer'));
  mount(app, page, allowArrivals);
  if (anchor?.isConnected && anchorTop !== undefined) {
    const delta = anchor.getBoundingClientRect().top - anchorTop;
    if (delta) window.scrollBy(0, delta);
  } else if (samePage) window.scrollTo(0, scroll);
}

/** Build controls from the host schema. The host independently validates submitted values. */
function renderForm(f: FormRequest) {
  currentForm = f.id;
  draft = structuredClone(f.initial);
  if (activePopup) {
    activePopup.close();
    activePopup.remove();
  } else
    previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  const cancel = () => api.postMessage({ type: 'cancel', id: f.id });
  const popup = createPopup(
    f,
    cancel,
    state?.connected || state?.busy
      ? {
          label: state.busy ? 'Cancel connection' : 'Disconnect',
          run: () => action('disconnect'),
        }
      : undefined,
  );
  const page = popup.content;
  formDeadline = popup.deadline;
  if (f.review) page.append(reviewContent(f.review));
  if (f.detail) page.append(el('pre', 'review', f.detail));
  if (f.previewChanges)
    page.append(
      button(
        'View changes in editor',
        () => api.postMessage({ type: 'previewChanges', id: f.id }),
        'secondary',
      ),
    );
  if (f.copyActions?.length)
    page.append(
      copyControls(f, (key) => {
        api.postMessage({ type: 'copyForm', id: f.id, key });
      }),
    );
  for (const link of f.links || [])
    page.append(
      button(
        setupLinks[link].label,
        () => api.postMessage({ type: 'link', id: f.id, link }),
        'back',
      ),
    );
  if (f.entries) {
    const entries = section('Recent activity');
    for (const entry of f.entries) entries.append(el('div', 'event', entry));
    if (!f.entries.length) entries.append(el('p', 'muted', 'No operations in this session.'));
    page.append(entries);
  }
  const body = el('form', 'form');
  const controls = new Map<string, { container: HTMLElement; sync: () => void }>();
  let filter = '';
  const visible = (field: Field) =>
    !field.when ||
    (Array.isArray(field.when) ? field.when : [field.when]).every((condition) =>
      condition.values.includes(String(draft[condition.key])),
    );
  const sync = () => {
    for (const field of f.fields) {
      const c = controls.get(field.key);
      if (c) {
        const wasHidden = c.container.hidden;
        c.container.hidden =
          !visible(field) ||
          (f.filterFields === true && !!filter && !field.label.toLowerCase().includes(filter));
        c.sync();
        if (wasHidden && !c.container.hidden && !filter && activePopup?.open)
          revealField(c.container);
      }
    }
    if (f.kind === 'oauth-approval' && submitButton && !submitButton.hasAttribute('aria-busy')) {
      submitButton.disabled =
        draft.matches !== true || (f.expiresAt !== undefined && f.expiresAt <= Date.now());
    }
  };
  const update = (field: Field, value: Value) => {
    draft[field.key] = value;
    if (
      field.key !== 'preset' &&
      field.key !== 'shellPermission' &&
      f.fields.some((x) => x.key === 'preset' && x.options?.some((o) => o.value === 'Custom'))
    )
      draft.preset = 'Custom';
    const option = field.options?.find((o) => o.value === value);
    if (option?.apply) Object.assign(draft, structuredClone(option.apply));
    sync();
  };
  if (f.filterFields) {
    const search = el('input');
    search.type = 'search';
    search.placeholder = 'Filter operations';
    search.setAttribute('aria-label', 'Filter operations');
    search.addEventListener('input', () => {
      filter = search.value.toLowerCase().trim();
      sync();
    });
    body.append(search);
  }
  for (const field of f.fields) {
    const wrap = el('div', 'field');
    const id = 'field-' + field.key;
    const label = el('label', 'field-label', field.label);
    label.htmlFor = id;
    wrap.append(label);
    if (field.description) wrap.append(el('p', 'muted field-help', field.description));
    if (field.link) {
      const link = field.link;
      wrap.append(
        button(
          setupLinks[link].label,
          () => api.postMessage({ type: 'link', id: f.id, link }),
          'back',
        ),
      );
    }
    let refresh = () => {};
    if (field.kind === 'choice' || field.kind === 'multi') {
      const group = el('div', 'choices');
      group.id = id;
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', field.label);
      const items = (field.options || []).map((option) => {
        const item = button(
          '',
          () => {
            if (field.kind === 'multi') {
              const old = draft[field.key] as string[];
              update(
                field,
                old.includes(option.value)
                  ? old.filter((v) => v !== option.value)
                  : [...old, option.value],
              );
            } else update(field, option.value);
          },
          'option choice-card',
        );
        const copy = el('span', 'option-copy');
        copy.append(el('strong', '', option.label));
        if (option.description) copy.append(el('span', 'muted', option.description));
        item.append(copy, glyph('success'));
        group.append(item);
        return { item, option };
      });
      if (items.length > 8) {
        const search = el('input');
        search.type = 'search';
        search.placeholder = 'Filter options';
        search.setAttribute('aria-label', 'Filter ' + field.label);
        search.addEventListener('input', () => {
          const q = search.value.toLowerCase();
          for (const { item, option } of items)
            item.hidden = !(option.label + ' ' + (option.description || ''))
              .toLowerCase()
              .includes(q);
        });
        wrap.append(search);
      }
      refresh = () => {
        for (const { item, option } of items) {
          const checked =
            field.kind === 'multi'
              ? (draft[field.key] as string[]).includes(option.value)
              : draft[field.key] === option.value;
          item.setAttribute('aria-pressed', String(checked));
          item.classList.toggle('selected', checked);
        }
      };
      wrap.append(group);
    } else if (field.kind === 'tabs') {
      const group = el('div', 'client-tabs');
      group.id = id;
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', field.label);
      const choices = (field.options || []).map((option) => {
        const b = button(option.label, () => update(field, option.value), 'client-tab');
        b.prepend(clientGlyph(option.value));
        group.append(b);
        return { b, option };
      });
      const help = el('div', 'client-help');
      help.setAttribute('role', 'status');
      refresh = () => {
        for (const { b, option } of choices)
          b.setAttribute('aria-pressed', String(draft[field.key] === option.value));
        help.textContent =
          field.options?.find((o) => o.value === draft[field.key])?.description || '';
      };
      wrap.append(group, help);
    } else if (field.kind === 'segments') {
      const group = el('div', 'segments');
      group.id = id;
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', field.label);
      const choices = (field.options || []).map((option) => {
        const b = button(option.label, () => update(field, option.value), 'segment');
        b.dataset.value = option.value;
        group.append(b);
        return { b, option };
      });
      refresh = () => {
        for (const { b, option } of choices)
          b.setAttribute('aria-pressed', String(draft[field.key] === option.value));
      };
      wrap.append(group);
    } else if (field.kind === 'select') {
      const input = el('select');
      input.id = id;
      for (const option of field.options || []) {
        const opt = el('option', '', option.label);
        opt.value = option.value;
        input.append(opt);
      }
      input.addEventListener('change', () => update(field, input.value));
      const hint = el('p', 'muted field-help');
      refresh = () => {
        input.value = String(draft[field.key]);
        hint.textContent = field.options?.find((o) => o.value === input.value)?.description || '';
        hint.hidden = !hint.textContent;
      };
      wrap.append(input, hint);
    } else if (field.kind === 'checkbox') {
      const input = el('input');
      input.id = id;
      input.type = 'checkbox';
      input.addEventListener('change', () => update(field, input.checked));
      refresh = () => {
        input.checked = !!draft[field.key];
      };
      wrap.classList.add('check-field');
      wrap.prepend(input);
    } else {
      const input = field.kind === 'textarea' ? el('textarea') : el('input');
      input.id = id;
      input.placeholder = field.placeholder || '';
      input.autocomplete = 'off';
      if (input instanceof HTMLInputElement)
        input.type =
          field.kind === 'password' ? 'password' : field.kind === 'number' ? 'number' : 'text';
      if (field.kind === 'number' && input instanceof HTMLInputElement) {
        input.min = String(field.min ?? 0);
        input.max = String(field.max ?? 100000);
        input.step = '1';
      } else input.maxLength = field.max ?? 4096;
      input.addEventListener('input', () => {
        draft[field.key] =
          field.kind === 'number'
            ? input.value.trim() === ''
              ? ''
              : Number(input.value)
            : input.value;
        sync();
      });
      refresh = () => {
        if (document.activeElement !== input) input.value = String(draft[field.key] ?? '');
      };
      wrap.append(input);
    }
    if (field.key === 'hours') {
      const shortcuts = el('div', 'row lifetime-shortcuts');
      for (const h of [8, 24, 168])
        shortcuts.append(button(h === 168 ? '7 days' : h + ' h', () => update(field, h), 'small'));
      wrap.append(shortcuts);
    }
    controls.set(field.key, { container: wrap, sync: refresh });
    body.append(wrap);
  }
  error = el('p', 'error');
  error.hidden = true;
  error.setAttribute('role', 'alert');
  body.append(error);
  const submit = el('button', f.danger ? 'danger' : 'primary', f.submit);
  submitButton = submit;
  submit.type = 'submit';
  body.id = 'popup-form';
  submit.setAttribute('form', body.id);
  popup.controls.append(submit);
  if (f.kind === 'operation' && f.alwaysAllow) {
    const always = button(
      'Allow Always',
      () => {
        if (submit.disabled || (f.expiresAt ?? 0) <= Date.now()) return;
        submit.disabled = true;
        always.disabled = true;
        api.postMessage({ type: 'alwaysAllow', id: f.id });
      },
      'secondary',
    );
    popup.controls.append(always);
    popup.controls.classList.add('three-actions');
    page.append(
      el(
        'p',
        'muted',
        'Allow Always remembers these exact validated parameters for this agent and workspace. The same parameters can have different effects if project contents change. Revoke the approval in Access.',
      ),
    );
  }
  body.addEventListener('submit', (event) => {
    event.preventDefault();
    if (submit.disabled || (f.expiresAt !== undefined && f.expiresAt <= Date.now())) return;
    submit.disabled = true;
    popup.controls.querySelectorAll<HTMLButtonElement>('button').forEach((b) => {
      if (b !== popup.deny) b.disabled = true;
    });
    submit.textContent = 'Working...';
    submit.setAttribute('aria-busy', 'true');
    api.postMessage({ type: 'submit', id: f.id, values: draft });
  });
  page.append(body);
  activePopup = popup.dialog;
  document.body.append(activePopup);
  app.inert = true;
  sync();
  activePopup.showModal();
  popup.deny.focus();
  tickDeadline();
}
/** Drop selections and frozen previews no longer retained by the host. */
function checkSelection() {
  if (frozen) {
    if (
      state?.totalCalls !== undefined &&
      frozenTotal !== undefined &&
      state.totalCalls < frozenTotal
    )
      frozenTotal = state.totalCalls;
    const ids = new Set(state?.records?.map((r) => r.id) || []);
    frozen = frozen.filter((r) => ids.has(r.id));
    const jobIds = new Set(state?.jobCards?.map((j) => j.id) || []);
    frozenJobs = frozenJobs?.filter((j) => jobIds.has(j.id));
    if (state?.captureDetails === false)
      frozen = frozen.map(({ requestPreview, responsePreview, ...r }) => ({
        ...r,
        hasDetail: false,
      }));
  }
  if (!selectionDetail) return;
  const exists =
    selectionDetail.kind === 'trace'
      ? state?.records?.some((r) => r.id === selectionDetail!.id)
      : state?.jobCards?.some((j) => j.id === selectionDetail!.id);
  if (!exists) {
    selectionDetail = undefined;
    inspection = undefined;
  } else if (selectionDetail.kind === 'trace' && state?.captureDetails === false)
    inspection = undefined;
}
window.addEventListener('message', (event) => {
  const message = event.data;
  if (message.type === 'navigate' && pages.includes(message.page)) {
    if (
      message.page === 'Access' &&
      message.accessTab === 'workspaces' &&
      !accessPending &&
      !dirtyPatch(accessPatch)
    ) {
      accessTab = 'workspaces';
      selectAccess(state?.accessModel?.agents[0]?.id || 'defaults', '*');
    }
    navigate(message.page);
    return;
  }
  if (message.type === 'accessSaved') {
    accessPending = false;
    accessPatch = emptyPatch();
    localMessage = undefined;
    if (!form) overview();
    return;
  }
  if (message.type === 'uiError' || message.type === 'copied') {
    accessPending = false;
    localMessage =
      message.type === 'copied'
        ? createNotice('success', 'Copied retained content.', undefined, 6500)
        : createNotice('error', 'Action failed', message.message);
    if (!form) overview();
    return;
  }
  if (message.type === 'formCopied' && form && message.id === currentForm) {
    const label = form.copyActions?.find((a) => a.key === message.key)?.label;
    const status = activePopup?.querySelector('.popup-copy-status');
    if (label && status instanceof HTMLElement) {
      status.textContent = label + ' copied to clipboard.';
      revealField(status);
    }
    return;
  }
  if (message.type === 'formError' && message.id === currentForm && error) {
    error.textContent = message.message;
    error.hidden = false;
    if (submitButton && form) {
      const disabled =
        (form.kind === 'oauth-approval' && draft.matches !== true) ||
        (form.expiresAt !== undefined && form.expiresAt <= Date.now());
      submitButton.disabled = disabled;
      activePopup?.querySelectorAll<HTMLButtonElement>('footer button').forEach((b) => {
        if (b !== submitButton) b.disabled = disabled;
      });
      submitButton.textContent = form.submit;
      submitButton.removeAttribute('aria-busy');
    }
    error.tabIndex = -1;
    error.focus();
    return;
  }
  if (message.type === 'inspection') {
    if (
      !form &&
      selected === 'Activity' &&
      selectionDetail?.kind === message.kind &&
      selectionDetail?.id === message.id
    ) {
      if (message.kind === 'trace' && state?.captureDetails === false) return;
      inspection = message;
      overview();
    }
    return;
  }
  if (message.type === 'activity') {
    if (!initialized) return;
    state = message.state;
    checkSelection();
    if (!form) overview(true);
    return;
  }
  if (message.type !== 'state') return;
  const first = !initialized;
  initialized = true;
  clearTimeout(startupTimer);
  state = message.state;
  form = message.form;
  if (first && form) overview(false);
  checkSelection();
  if (form) {
    if (currentForm !== form.id) renderForm(form);
  } else {
    currentForm = '';
    draft = {};
    error = undefined;
    submitButton = undefined;
    formDeadline = undefined;
    const wasOpen = !!activePopup;
    activePopup?.close();
    activePopup?.remove();
    activePopup = undefined;
    app.inert = false;
    overview(true);
    if (wasOpen) {
      if (previousFocus?.isConnected) previousFocus.focus();
      else app.querySelector<HTMLElement>('[aria-current="page"]')?.focus();
      previousFocus = undefined;
    }
  }
});
requestStartup();
