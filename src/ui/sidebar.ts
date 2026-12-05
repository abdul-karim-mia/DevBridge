/** Validates webview messages and serializes local actions. Form submissions are bound to a specific request ID. */
import * as vscode from 'vscode';
import { startupMarkup, startupStyles } from './startup';
import type { AccessPatch } from '../core/access-model';
import type { ApprovalFailure } from '../core/approvals';
type FormFailure = ApprovalFailure | 'denied';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  Form,
  FormRequest,
  FormCopyKey,
  Summary,
  Values,
  Action,
  TargetAction,
  inbound,
  validateForm,
} from './protocol';
type Pending = {
  form: FormRequest;
  validate?: (values: Values) => void;
  copy?: (key: FormCopyKey) => Promise<void>;
  copying?: boolean;
  preview?: () => Promise<void>;
  resolve: (value: Values | undefined) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanup?: () => void;
  onFailure?: (reason: FormFailure) => void;
};
type PickItem = string | { label: string; description?: string; detail?: string };
type PickOptions = {
  title?: string;
  placeHolder?: string;
  canPickMany?: boolean;
  signal?: AbortSignal;
};
export class Sidebar implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView | vscode.WebviewPanel;
  private sidebarView?: vscode.WebviewView;
  private panel?: vscode.WebviewPanel;
  private viewDisposables: vscode.Disposable[] = [];
  private pending?: Pending;
  private disposed = false;
  private running = false;
  private pulse?: ReturnType<typeof setInterval>;
  private lastPulse = '';
  private page: 'Home' | 'Agents' | 'Access' | 'Activity' | 'Project' | 'Settings' = 'Home';
  private lastDetailRequest = 0;
  private activityTimer?: ReturnType<typeof setTimeout>;
  constructor(
    private context: vscode.ExtensionContext,
    private snapshot: (includeProjects: boolean) => Summary,
    private onAction: (action: Action) => Promise<unknown> | unknown,
    private report: (message: string) => void,
    private onTarget: (action: TargetAction, id: string) => Promise<unknown> | unknown = () => {},
    private inspectDetail: (kind: 'trace' | 'job', id: string | number) => unknown = () =>
      undefined,
    private saveAccess: (
      revision: string,
      scope: string,
      root: string,
      patch: AccessPatch,
    ) => Promise<void> = async () => {
      throw Error('Access editor unavailable');
    },
    private onIdle: () => void = () => {},
    private onProjectView: () => void = () => {},
  ) {}
  get visible() {
    return !!this.view?.visible;
  }
  get projectVisible() {
    return this.visible && this.page === 'Project';
  }
  get readyForApproval() {
    return !this.disposed && !this.pending && !this.running;
  }
  private clearViewListeners() {
    for (const d of this.viewDisposables) d.dispose();
    this.viewDisposables = [];
  }
  resolveWebviewView(view: vscode.WebviewView) {
    this.sidebarView = view;
    view.onDidDispose(() => {
      if (this.sidebarView === view) this.sidebarView = undefined;
    });
    if (this.panel) {
      view.webview.html = this.editorPlaceholder();
      return;
    }
    this.attach(view);
  }
  private editorPlaceholder() {
    return '<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'"><p>DevBridge is open in the editor. Close that panel to return here.</p></html>';
  }
  openEditor() {
    if (this.disposed || this.pending) return;
    if (this.panel) {
      this.panel.reveal();
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      'devbridge.controlCenter',
      'DevBridge Control Center',
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true },
    );
    this.panel = panel;
    this.attach(panel);
    if (this.sidebarView) this.sidebarView.webview.html = this.editorPlaceholder();
    panel.onDidDispose(() => {
      if (this.panel === panel) this.panel = undefined;
      if (!this.disposed && this.sidebarView) this.attach(this.sidebarView);
    });
  }
  async focus() {
    if (this.panel) this.panel.reveal();
    else await vscode.commands.executeCommand('devbridge.connection.focus');
  }
  private attach(view: vscode.WebviewView | vscode.WebviewPanel) {
    this.clearViewListeners();
    this.view = view;
    this.page = 'Home';
    const root = this.context.extensionUri;
    const dist = vscode.Uri.joinPath(root, 'dist'),
      media = vscode.Uri.joinPath(root, 'media');
    view.webview.options = { enableScripts: true, localResourceRoots: [dist, media] };
    const script = view.webview.asWebviewUri(vscode.Uri.joinPath(dist, 'sidebar.js'));
    const css = view.webview.asWebviewUri(vscode.Uri.joinPath(media, 'sidebar.css'));
    const nonce = randomBytes(18).toString('base64');
    view.webview.html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${view.webview.cspSource} 'nonce-${nonce}'; img-src data:; script-src 'nonce-${nonce}';"><style nonce="${nonce}">${startupStyles}</style><link rel="stylesheet" href="${css}"><title>DevBridge</title></head><body><main id="app">${startupMarkup(String(this.context.extension.packageJSON.version || ''))}</main><script nonce="${nonce}" src="${script}"></script></body></html>`;
    this.viewDisposables.push(
      view.webview.onDidReceiveMessage((raw) => {
        if (this.view === view) void this.receive(raw);
      }),
      ('onDidChangeVisibility' in view
        ? view.onDidChangeVisibility
        : view.onDidChangeViewState
      ).call(view, () => {
        if (this.view !== view) return;
        this.syncPulse();
        if (view.visible) {
          this.update();
          if (this.projectVisible) this.onProjectView();
        }
      }),
      view.onDidDispose(() => {
        if (this.view === view) {
          this.clearViewListeners();
          this.view = undefined;
          if (this.pulse) {
            clearInterval(this.pulse);
            this.pulse = undefined;
          }
          if (this.activityTimer) {
            clearTimeout(this.activityTimer);
            this.activityTimer = undefined;
          }
          this.cancel();
        }
      }),
    );
    this.update();
    this.syncPulse();
  }
  private syncPulse() {
    if (this.pulse) clearInterval(this.pulse);
    this.pulse = this.visible ? setInterval(() => this.publishActivity(), 1000) : undefined;
  }
  /** Validate inbound webview messages and serialize local administrative actions. */
  private async receive(raw: unknown) {
    const parsed = inbound.safeParse(raw);
    if (!parsed.success) return;
    const msg = parsed.data;
    if (msg.type === 'ready' || msg.type === 'pageChanged') {
      if (msg.page) this.page = msg.page;
      this.update();
      if (this.projectVisible) this.onProjectView();
      return;
    }
    if (msg.type === 'saveAccess' || msg.type === 'copyInspection') {
      if (!this.visible || this.pending || this.running) {
        void this.view?.webview.postMessage({
          type: 'uiError',
          message: 'Another action is in progress. Try again.',
        });
        return;
      }
      this.running = true;
      this.update();
      try {
        if (msg.type === 'saveAccess') {
          await this.saveAccess(msg.revision, msg.scope, msg.root, msg.patch);
          void this.view?.webview.postMessage({ type: 'accessSaved' });
        } else {
          const value = this.inspectDetail(msg.kind === 'job' ? 'job' : 'trace', msg.id) as
            { text?: string; request?: { text: string }; response?: { text: string } } | undefined;
          const content = msg.kind === 'job' ? value?.text : value?.[msg.kind]?.text;
          if (content === undefined) throw Error('Retained content is unavailable');
          await vscode.env.clipboard.writeText(content);
          void this.view?.webview.postMessage({ type: 'copied' });
        }
      } catch (e) {
        void this.view?.webview.postMessage({
          type: 'uiError',
          message: e instanceof Error ? e.message : 'Action failed',
        });
      } finally {
        this.running = false;
        this.update();
      }
      return;
    }
    if (msg.type === 'inspectDetail' || msg.type === 'inspectJob') {
      if (!this.visible || this.pending || Date.now() - this.lastDetailRequest < 200) return;
      this.lastDetailRequest = Date.now();
      const kind = msg.type === 'inspectDetail' ? 'trace' : 'job';
      try {
        const value = this.inspectDetail(kind, msg.id);
        void this.view?.webview.postMessage({
          type: 'inspection',
          kind,
          id: msg.id,
          value: value ?? null,
        });
      } catch {
        void this.view?.webview.postMessage({ type: 'inspection', kind, id: msg.id, value: null });
      }
      return;
    }
    if (msg.type === 'link') {
      if (
        this.pending?.form.id === msg.id &&
        this.visible &&
        (this.pending.form.expiresAt ?? 0) > Date.now() &&
        (this.pending.form.fields.some((f) => f.link === msg.link) ||
          this.pending.form.links?.includes(msg.link))
      ) {
        try {
          await this.onAction(msg.link);
        } catch {
          void this.view?.webview.postMessage({
            type: 'formError',
            id: msg.id,
            message: 'Unable to open the provider website.',
          });
        }
      }
      return;
    }
    if (msg.type === 'previewChanges') {
      const p = this.pending;
      if (
        !this.visible ||
        !p ||
        p.form.id !== msg.id ||
        p.form.kind !== 'operation' ||
        !p.form.previewChanges ||
        !p.preview ||
        p.copying ||
        (p.form.expiresAt ?? 0) <= Date.now()
      )
        return;
      p.copying = true;
      try {
        await p.preview();
      } catch (e) {
        if (this.pending === p)
          void this.view?.webview.postMessage({
            type: 'formError',
            id: msg.id,
            message: e instanceof Error ? e.message : 'Preview unavailable',
          });
      } finally {
        p.copying = false;
      }
      return;
    }
    if (msg.type === 'copyForm') {
      const pending = this.pending;
      if (
        !this.visible ||
        !pending ||
        pending.form.id !== msg.id ||
        pending.copying ||
        !pending.copy ||
        (pending.form.expiresAt ?? 0) <= Date.now() ||
        !pending.form.copyActions?.some((a) => a.key === msg.key)
      )
        return;
      pending.copying = true;
      try {
        await pending.copy(msg.key);
        if (this.pending === pending)
          void this.view?.webview.postMessage({ type: 'formCopied', id: msg.id, key: msg.key });
      } catch {
        if (this.pending === pending)
          void this.view?.webview.postMessage({
            type: 'formError',
            id: msg.id,
            message: 'Unable to copy this value.',
          });
      } finally {
        pending.copying = false;
      }
      return;
    }
    if (msg.type === 'alwaysAllow') {
      const p = this.pending;
      if (
        this.visible &&
        p?.form.id === msg.id &&
        p.form.kind === 'operation' &&
        p.form.alwaysAllow === true &&
        p.form.fields.length === 0 &&
        !p.copying &&
        (p.form.expiresAt ?? 0) > Date.now()
      )
        this.finish({ remember: true });
      return;
    }
    if (msg.type === 'submit' || msg.type === 'cancel') {
      const pending = this.pending;
      if (!pending || pending.form.id !== msg.id) return;
      if ((pending.form.expiresAt ?? 0) <= Date.now()) {
        this.finish(undefined, 'timeout');
        return;
      }
      if (msg.type === 'cancel') {
        this.finish(undefined, 'denied');
        return;
      }
      if (!this.visible) return;
      if (pending.copying) {
        void this.view?.webview.postMessage({
          type: 'formError',
          id: msg.id,
          message: 'Finish copying the value before continuing.',
        });
        return;
      }
      try {
        const values = validateForm(pending.form, msg.values);
        pending.validate?.(values);
        this.finish(values);
      } catch (e) {
        void this.view?.webview.postMessage({
          type: 'formError',
          id: msg.id,
          message: (e as Error).message,
        });
      }
      return;
    }
    if (msg.type === 'target') {
      if (this.pending || this.running) return;
      this.running = true;
      this.update();
      try {
        await this.onTarget(msg.action, msg.id);
      } catch (e) {
        this.report(e instanceof Error ? e.message : String(e));
      } finally {
        this.running = false;
        this.update();
      }
      return;
    }
    if (
      (this.pending || this.running) &&
      msg.action !== 'disconnect' &&
      msg.action !== 'automationStop'
    )
      return;
    if (msg.action === 'disconnect' || msg.action === 'automationStop') {
      try {
        await this.onAction(msg.action);
      } catch (e) {
        this.report(e instanceof Error ? e.message : String(e));
      } finally {
        this.update();
      }
      return;
    }
    this.running = true;
    this.update();
    try {
      await this.onAction(msg.action);
    } catch (e) {
      this.report(e instanceof Error ? e.message : String(e));
    } finally {
      this.running = false;
      this.update();
    }
  }
  activity() {
    if (this.activityTimer || !this.visible) return;
    this.activityTimer = setTimeout(() => {
      this.activityTimer = undefined;
      this.publishActivity();
    }, 32);
  }
  private publishActivity() {
    if (!this.visible) return;
    const state = { ...this.snapshot(this.page === 'Project'), uiBusy: this.running },
      fingerprint = JSON.stringify(state);
    if (fingerprint === this.lastPulse) return;
    this.lastPulse = fingerprint;
    void this.view?.webview.postMessage({ type: 'activity', state });
  }
  async navigate(
    page: 'Home' | 'Access' | 'Agents' | 'Project' | 'Activity' | 'Settings',
    accessTab?: 'workspaces',
  ) {
    await this.focus();
    void this.view?.webview.postMessage({ type: 'navigate', page, accessTab });
  }
  update() {
    if (this.visible && !this.disposed) {
      const state = { ...this.snapshot(this.page === 'Project'), uiBusy: this.running };
      this.lastPulse = JSON.stringify(state);
      void this.view?.webview.postMessage({
        type: 'state',
        state,
        form: this.pending?.form ?? null,
      });
    }
    if (this.readyForApproval) this.onIdle();
  }
  /** Resolve the pending form and release its timer and listeners. */
  private finish(value?: Values, reason: FormFailure = 'cancelled') {
    const pending = this.pending;
    if (!pending) return;
    this.pending = undefined;
    clearTimeout(pending.timer);
    pending.cleanup?.();
    if (value === undefined) pending.onFailure?.(reason);
    pending.resolve(value);
    this.update();
  }
  private finishIf(id: string, reason: FormFailure = 'cancelled') {
    if (this.pending?.form.id === id) this.finish(undefined, reason);
  }
  cancel() {
    this.finish();
  }
  dispose() {
    if (this.pulse) {
      clearInterval(this.pulse);
      this.pulse = undefined;
    }
    if (this.activityTimer) {
      clearTimeout(this.activityTimer);
      this.activityTimer = undefined;
    }
    this.disposed = true;
    this.panel?.dispose();
    this.clearViewListeners();
    this.cancel();
  }
  /** Create a request-bound form with cancellation and a bounded lifetime. */
  async ask(
    form: Form,
    timeout = 120000,
    validate?: (values: Values) => void,
    signal?: AbortSignal,
    copy?: (key: FormCopyKey) => Promise<void>,
    preview?: () => Promise<void>,
    onFailure?: (reason: FormFailure) => void,
  ): Promise<Values | undefined> {
    if (this.disposed || this.pending || signal?.aborted || timeout <= 0) {
      onFailure?.(
        signal?.aborted
          ? 'cancelled'
          : timeout <= 0
            ? 'timeout'
            : this.pending
              ? 'busy'
              : 'unavailable',
      );
      return undefined;
    }
    const id = randomUUID();
    const answer = new Promise<Values | undefined>((resolve) => {
      const abort = () => this.finishIf(id);
      this.pending = {
        form: { ...form, id, expiresAt: Date.now() + timeout },
        validate,
        copy,
        preview,
        onFailure,
        resolve,
        timer: setTimeout(() => {
          this.report('Form expired. Open it again to continue.');
          this.finishIf(id, 'timeout');
        }, timeout),
        cleanup: () => signal?.removeEventListener('abort', abort),
      };
      signal?.addEventListener('abort', abort, { once: true });
    });
    this.update();
    if (!this.visible)
      try {
        await this.focus();
      } catch {
        this.finishIf(id, 'unavailable');
      }
    this.update();
    return answer;
  }
  pick<T extends PickItem>(
    items: readonly T[],
    options: PickOptions & { canPickMany: true },
  ): Promise<T[] | undefined>;
  pick<T extends PickItem>(items: readonly T[], options?: PickOptions): Promise<T | undefined>;
  async pick<T extends PickItem>(
    items: readonly T[],
    options: PickOptions = {},
  ): Promise<T | T[] | undefined> {
    if (!items.length) return;
    const result = await this.ask(
      {
        title: options.title || 'Choose an option',
        description: options.placeHolder,
        fields: [
          {
            key: 'selection',
            label: options.canPickMany ? 'Select items' : 'Options',
            kind: options.canPickMany ? 'multi' : 'choice',
            required: true,
            options: items.map((item, i) => ({
              value: String(i),
              label: typeof item === 'string' ? item : item.label,
              description:
                typeof item === 'string'
                  ? undefined
                  : [item.description, item.detail].filter(Boolean).join(' · '),
            })),
          },
        ],
        initial: { selection: options.canPickMany ? [] : '0' },
        submit: options.canPickMany ? 'Continue' : 'Select',
      },
      120000,
      undefined,
      options.signal,
    );
    if (!result) return;
    return options.canPickMany
      ? (result.selection as string[]).map((i) => items[Number(i)])
      : items[Number(result.selection)];
  }
  async input(
    options: {
      title?: string;
      prompt?: string;
      placeHolder?: string;
      value?: string;
      password?: boolean;
      validateInput?: (value: string) => string | undefined;
    },
    multiline = false,
  ) {
    const result = await this.ask(
      {
        title: options.title || 'Enter value',
        description: options.prompt,
        fields: [
          {
            key: 'value',
            label: options.title || 'Value',
            kind: multiline ? 'textarea' : options.password ? 'password' : 'text',
            placeholder: options.placeHolder,
            max: multiline ? 12000 : 4096,
          },
        ],
        initial: { value: options.value || '' },
        submit: 'Continue',
      },
      120000,
      (values) => {
        const error = options.validateInput?.(String(values.value));
        if (error) throw Error(error);
      },
    );
    return result ? String(result.value) : undefined;
  }
  /** An arriving OAuth request can replace its setup instructions, never an unrelated approval. */
  dismissOAuthSetup() {
    if (this.pending?.form.kind === 'oauth-setup') this.finish();
  }
  async confirm(
    title: string,
    detail: string,
    submit: string,
    security = false,
    signal?: AbortSignal,
  ) {
    // All prompts are request-bound; a concurrent prompt fails closed instead of stacking native dialogs.
    return !!(await this.ask(
      {
        kind: 'confirm',
        title,
        detail,
        fields: [],
        initial: {},
        submit,
        danger: security,
        cancelLabel: 'Cancel',
      },
      120000,
      undefined,
      signal,
    ));
  }
}
