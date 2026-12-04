import type { Action, TargetAction } from './protocol';
import { assets } from './icon-assets';
import { avatarInitials, clientLabel, type AgentIdentity } from '../core/agent-identity';
export type Send = (action: Action) => void;
export type Target = (action: TargetAction, id: string) => void;
export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string) => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
};
export function button(
  text: string,
  click: () => void,
  style = 'secondary',
  disabled = false,
  key?: string,
) {
  const b = el('button', style, text);
  b.type = 'button';
  b.disabled = disabled;
  if (key) b.dataset.focus = key;
  b.onclick = click;
  const name: Record<string, string> = {
    'Copy endpoint': 'copy',
    Copy: 'copy',
    Restart: 'restart',
    Disconnect: 'stop',
    'Connect gateway': 'plug',
    '+ Connect agent': 'add',
    Pause: 'pause',
    Resume: 'resume',
    'More actions': 'more',
    Rotate: 'key',
    Revoke: 'delete',
    'Stop process': 'stop',
    'Save permissions': 'success',
    'Manage workspaces': 'folder',
    '‹ Back': 'back',
  };
  if (name[text]) {
    b.prepend(glyph(name[text]));
    b.classList.add('icon-button');
  }
  return b;
}
export function section(title: string) {
  const s = el('section', 'section');
  s.dataset.key = 'section:' + title;
  s.append(el('h3', 'eyebrow', title));
  return s;
}
export function detail(label: string, value: string) {
  const row = el('div', 'detail');
  row.append(el('span', 'muted', label), el('span', 'detail-value', value));
  return row;
}
export function heading(title: string, subtitle?: string) {
  const h = el('header', 'heading');
  h.dataset.key = 'heading';
  h.append(el('h2', '', title));
  if (subtitle) h.append(el('p', 'muted', subtitle));
  return h;
}
export function nav(
  title: string,
  description: string,
  click: () => void,
  disabled = false,
  key?: string,
) {
  const b = button('', click, 'nav', disabled, key);
  const copy = el('span', 'nav-copy');
  copy.append(el('strong', '', title), el('span', 'muted', description));
  b.append(copy, glyph('next'));
  return b;
}
export function row(...nodes: HTMLElement[]) {
  const r = el('div', 'row');
  r.append(...nodes);
  return r;
}
export function pill(label: string, tone = 'neutral') {
  return el('span', 'pill ' + tone, label);
}
export function date(value: number) {
  return value
    ? new Date(value).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : 'No activity yet';
}
export function duration(ms: number) {
  return ms >= 1000 ? (ms / 1000).toFixed(1) + ' s' : ms + ' ms';
}
export function empty(text: string) {
  const n = el('div', 'empty');
  n.append(glyph('info'), el('span', '', text));
  return n;
}
/** Single accessible switch for settings and permissions. Actions still run on the host. */
export function switchControl(
  label: string,
  on: boolean,
  change: () => void,
  disabled = false,
  key?: string,
  ariaLabel = label,
  icon?: string,
) {
  const control = button('', change, 'device-switch', disabled, key);
  control.setAttribute('role', 'switch');
  control.setAttribute('aria-checked', String(on));
  control.setAttribute('aria-label', ariaLabel);
  const copy = el('span', 'switch-label');
  if (icon) copy.append(glyph(icon));
  copy.append(el('strong', '', label));
  const track = el('span', 'device-switch-track');
  track.append(el('span', 'device-switch-thumb'));
  control.append(copy, track);
  return control;
}
export function settingsGroup(title: string, icon: string) {
  const group = keyed(el('section', 'settings-group'), 'settings-' + title);
  const header = el('h3', 'settings-group-title');
  header.append(glyph(icon), el('span', '', title));
  const content = el('div', 'settings-group-body');
  group.append(header, content);
  return { group, content };
}
export function keyed<T extends HTMLElement>(node: T, key: string) {
  node.dataset.key = key;
  return node;
}
let iconSequence = 0;
const iconTemplates = new Map<string, SVGElement>();
/** Clone a bundled SVG template and namespace brand definition IDs to avoid collisions. */
export function glyph(name: string) {
  const asset = assets[name] || assets.custom;
  const n = keyed(el('span', 'glyph' + (asset.brand ? ' brand-glyph' : '')), 'icon-' + name);
  n.setAttribute('aria-hidden', 'true');
  let template = iconTemplates.get(name);
  if (!template) {
    template = document.importNode(
      new DOMParser().parseFromString(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
          asset.width +
          ' ' +
          asset.height +
          '" fill="currentColor" focusable="false">' +
          asset.body +
          '</svg>',
        'image/svg+xml',
      ).documentElement,
      true,
    ) as unknown as SVGElement;
    iconTemplates.set(name, template);
  }
  const prefix = 'db-icon-' + ++iconSequence + '-';
  const svg = template.cloneNode(true) as SVGElement;
  if (asset.brand)
    for (const node of svg.querySelectorAll('*'))
      for (const attr of Array.from(node.attributes)) {
        const value =
          attr.name === 'id'
            ? prefix + attr.value
            : attr.value
                .replace(/url\(#([^)]+)\)/g, (_, id) => 'url(#' + prefix + id + ')')
                .replace(/^#(.+)$/, (_, id) =>
                  attr.localName === 'href' ? '#' + prefix + id : attr.value,
                );
        if (value !== attr.value) node.setAttributeNS(attr.namespaceURI, attr.name, value);
      }
  n.append(svg);
  return n;
}
export function clientGlyph(value: string) {
  const key = value.toLowerCase();
  return glyph(
    key === 'chatgpt' || key.startsWith('chatgpt ')
      ? 'chatgpt'
      : key === 'claude' || key.startsWith('claude ')
        ? 'claude'
        : key === 'gemini' || key.startsWith('gemini ')
          ? 'gemini'
          : key === 'ngrok'
            ? 'ngrok'
            : key.includes('cloudflare')
              ? 'cloudflare'
              : key === 'localhost'
                ? 'server'
                : 'custom',
  );
}
/** Shared avatar. No remote URL is inserted into the DOM. */
export function agentAvatar(
  a: { id?: string; name: string; identity?: AgentIdentity; avatarData?: string },
  small = false,
) {
  const n = el('span', 'agent-avatar' + (small ? ' agent-avatar-small' : ''));
  n.title = clientLabel(a.identity);
  n.setAttribute('aria-hidden', 'true');
  const identity = a.identity,
    type = identity?.overrideType || identity?.type,
    preference = identity?.avatar || 'auto';
  const icons: Record<string, string> = {
    chatgpt: 'chatgpt',
    claude: 'claude',
    gemini: 'gemini',
    cursor: 'cursor',
    vscode: 'vscode',
    codex: 'codex',
    cline: 'cline',
  };
  if (preference === 'auto' && type && icons[type]) n.append(glyph(icons[type]));
  else if (
    (preference === 'auto' || preference === 'local') &&
    a.avatarData &&
    a.avatarData.startsWith('data:image/png;base64,') &&
    a.avatarData.length <= 44022 &&
    /^[A-Za-z0-9+/=]+$/.test(a.avatarData.slice(22))
  ) {
    const img = el('img');
    img.src = a.avatarData;
    img.alt = '';
    img.onerror = () => {
      img.remove();
      n.textContent = avatarInitials(a.name);
    };
    n.append(img);
  } else if (preference !== 'auto' && preference !== 'initials' && preference !== 'local')
    n.append(
      glyph(preference === 'bot' ? 'Agents' : preference === 'terminal' ? 'terminal' : 'custom'),
    );
  else if (preference === 'auto' && type && icons[type]) n.append(glyph(icons[type]));
  else {
    n.textContent = avatarInitials(a.name);
    let hash = 0;
    for (const ch of a.id || a.name) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
    n.dataset.avatarColor = String((hash >>> 0) % 6);
  }
  return n;
}
/** Render keyboard-focusable choices with explicit selected states. */
export function segments<T extends string>(
  label: string,
  options: readonly T[],
  value: T,
  change: (v: T) => void,
  key: string,
  display: (v: T) => string = (v) => v,
) {
  const group = keyed(el('div', 'segments'), key);
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', label);
  for (const option of options) {
    const b = button(display(option), () => change(option), 'segment', false, key + '-' + option);
    b.setAttribute('aria-pressed', String(option === value));
    group.append(b);
  }
  return group;
}
