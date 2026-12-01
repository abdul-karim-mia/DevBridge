import type { Action, TargetAction } from './protocol';
import { assets } from './icon-assets';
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
  return el('p', 'empty', text);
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
