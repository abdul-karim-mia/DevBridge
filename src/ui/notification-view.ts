import { button, el, glyph, keyed } from './components';
import type { Notice } from '../core/notifications';
import { motionMark } from './motion';

/** Text-only content; a notice never performs an authorization action. */
export function notificationView(
  notice: Notice,
  dismiss?: () => void,
  actions: HTMLElement[] = [],
) {
  const box = motionMark(
    keyed(el('section', 'notification notification-' + notice.tone), 'notification-' + notice.id),
    'presence',
  );
  const icon = glyph(
    { info: 'plug', success: 'success', warning: 'failed', error: 'activityFailed' }[notice.tone],
  );
  icon.classList.add('notification-icon');
  icon.setAttribute('aria-hidden', 'true');
  const body = el('div', 'notification-body');
  const text = el('div', 'notification-content');
  text.setAttribute('role', notice.tone === 'error' ? 'alert' : 'status');
  text.append(el('strong', 'notification-title', notice.title));
  if (notice.message) text.append(el('p', 'notification-message', notice.message));
  body.append(text);
  if (actions.length) {
    const buttons = el('div', 'notification-actions');
    buttons.append(...actions);
    body.append(buttons);
  }
  box.append(icon, body);
  if (dismiss && notice.dismissible !== false) {
    const close = button(
      '×',
      dismiss,
      'notification-dismiss',
      false,
      'dismiss-notification-' + notice.id,
    );
    close.setAttribute('aria-label', 'Dismiss notification: ' + notice.title);
    close.title = 'Dismiss notification';
    box.append(close);
  }
  return box;
}
