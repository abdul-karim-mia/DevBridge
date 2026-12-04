/** Shared modal shell for every local prompt. Rendering never grants authorization. */
import { button, agentAvatar, el, glyph, pill } from './components';
import { oauthIdentity, recognizeClient } from '../core/agent-identity';
import type { FormRequest, FormCopyKey, OAuthReview } from './protocol';

export function reviewContent(review: OAuthReview) {
  const root = el('div', 'oauth-review');
  const identity = el('div', 'popup-identity');
  const copy = el('div', 'popup-identity-copy');
  copy.append(
    el('strong', '', review.agent),
    el('span', 'muted', 'OAuth authorization · ' + review.client),
  );
  identity.append(
    agentAvatar({ name: review.agent, identity: oauthIdentity(recognizeClient(review.client)) }),
    copy,
  );
  root.append(identity);
  const code = el('div', 'verification-code');
  code.append(
    el('span', 'eyebrow', 'Browser verification code'),
    el('strong', '', review.comparison),
    el('p', 'muted', 'Approve only if this exact code matches your browser.'),
  );
  root.append(code);
  const workspaces = el('div', 'popup-review-section');
  workspaces.append(el('h3', 'eyebrow', 'Authorized workspaces'));
  for (const name of review.workspaces) {
    const row = el('div', 'popup-review-row');
    row.append(glyph('folder'), el('span', '', name));
    workspaces.append(row);
  }
  root.append(workspaces);
  const permissions = el('div', 'popup-review-section');
  permissions.append(el('h3', 'eyebrow', 'Requested permissions'));
  for (const permission of review.permissions) {
    const row = el('div', 'popup-review-row');
    row.append(
      el('span', '', permission.label),
      pill(
        permission.decision === 'allow' ? 'Allow' : permission.decision === 'ask' ? 'Ask' : 'Deny',
        permission.decision === 'allow'
          ? 'good'
          : permission.decision === 'ask'
            ? 'warn'
            : 'neutral',
      ),
    );
    permissions.append(row);
  }
  root.append(permissions);
  if (review.warning) root.append(el('p', 'popup-warning', review.warning));
  const detail = el('div', 'popup-review-section');
  detail.append(
    el('h3', 'eyebrow', 'Callback'),
    el('p', 'popup-callback', review.callback),
    el('h3', 'eyebrow', 'Grant lifetime'),
    el('p', '', review.lifetime),
    el(
      'p',
      'muted',
      'Authorization persists at the same gateway URL until expiration or revocation.',
    ),
  );
  root.append(detail);
  return root;
}
export function createPopup(
  f: FormRequest,
  cancel: () => void,
  disconnect?: { label: string; run: () => void },
) {
  const dialog = el('dialog', 'shared-popup');
  dialog.dataset.kind = f.kind || 'form';
  dialog.setAttribute('aria-labelledby', 'popup-title');
  dialog.setAttribute('aria-describedby', 'popup-description');
  const layout = el('div', 'popup-layout');
  const head = el('header', 'popup-header');
  const kicker = el('div', 'popup-kicker');
  kicker.append(
    glyph(
      f.kind === 'oauth-approval' || f.kind === 'operation' || f.danger ? 'Access' : 'devbridge',
    ),
    el(
      'span',
      '',
      f.kind === 'oauth-approval'
        ? 'OAuth authorization'
        : f.kind === 'operation'
          ? 'Operation review'
          : 'DevBridge',
    ),
  );
  const close = button('×', cancel, 'popup-close');
  close.setAttribute('aria-label', 'Close dialog');
  const title = el('h2', '', f.title);
  title.id = 'popup-title';
  const description = el('p', 'muted', f.description || 'Review the details before continuing.');
  description.id = 'popup-description';
  head.append(kicker, close, title, description);
  const deadline = el('div', 'form-deadline muted');
  if (f.expiresAt) head.append(deadline);
  const content = el('div', 'popup-content');
  const footer = el('footer', 'popup-footer');
  const controls = el('div', 'popup-actions');
  const deny = button(f.cancelLabel || 'Cancel', cancel, 'secondary');
  deny.autofocus = true;
  controls.append(deny);
  footer.append(controls);
  if (disconnect) footer.append(button(disconnect.label, disconnect.run, 'popup-disconnect'));
  layout.append(head, content, footer);
  dialog.append(layout);
  // Escape cancels on the host rather than merely hiding a still-live authorization.
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    cancel();
  });
  return { dialog, content, controls, deny, deadline };
}
export function copyControls(f: FormRequest, copy: (key: FormCopyKey) => void) {
  const root = el('div', 'popup-copy-list');
  const status = el('p', 'muted popup-copy-status');
  status.setAttribute('role', 'status');
  for (const action of f.copyActions || []) {
    const item = el('div', 'popup-copy-row');
    const desc = el('div', 'popup-identity-copy');
    desc.append(el('strong', '', action.label));
    if (action.description) desc.append(el('span', 'muted', action.description));
    const b = button('Copy', () => copy(action.key), 'small');
    b.dataset.copyKey = action.key;
    b.setAttribute('aria-label', 'Copy ' + action.label);
    item.append(desc, b);
    root.append(item);
  }
  root.append(status);
  return root;
}
