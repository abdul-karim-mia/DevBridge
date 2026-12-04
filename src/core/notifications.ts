/** Shared sidebar notification model. Expiry and dismissal are presentation only. */
export type NoticeTone = 'info' | 'success' | 'warning' | 'error';
export type Notice = {
  id: string;
  tone: NoticeTone;
  title: string;
  message?: string;
  expiresAt?: number;
  dismissible?: boolean;
};
let sequence = 0;
export function createNotice(
  tone: NoticeTone,
  title: string,
  message?: string,
  durationMs?: number,
  now = Date.now(),
): Notice {
  return {
    id: String(++sequence),
    tone,
    title,
    ...(message ? { message } : {}),
    ...(durationMs === undefined ? {} : { expiresAt: now + durationMs }),
    dismissible: true,
  };
}
export function visibleNotice(
  notice: Notice | undefined,
  dismissed?: string,
  now = Date.now(),
): notice is Notice {
  return (
    !!notice &&
    notice.id !== dismissed &&
    (notice.expiresAt === undefined || notice.expiresAt > now)
  );
}
export function remainingTime(expiresAt: number, now = Date.now()) {
  const seconds = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}
