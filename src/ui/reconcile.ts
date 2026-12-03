/** Reconcile local, trusted DOM trees; never parse payload text as HTML.
 * Keys keep live rows, focus and consoles stable during snapshot refreshes. */
import { MotionBatch } from './motion';
function key(node: Node): string | undefined {
  if (!(node instanceof HTMLElement)) return;
  return node.dataset.key || node.dataset.focus || node.dataset.scrollKey || node.id || undefined;
}
function compatible(a: Node, b: Node) {
  return a.nodeType === b.nodeType && a.nodeName === b.nodeName && key(a) === key(b);
}
/** Reuse compatible nodes by stable identity, synchronizing handlers and properties while preserving focus and console elements where possible. */
export function reconcile(current: Node, next: Node, motion = new MotionBatch()): Node {
  if (!compatible(current, next)) {
    current.parentNode?.replaceChild(next, current);
    motion.insert(next);
    return next;
  }
  if (current.nodeType === Node.TEXT_NODE) {
    if (current.nodeValue !== next.nodeValue) current.nodeValue = next.nodeValue;
    return current;
  }
  if (!(current instanceof HTMLElement) || !(next instanceof HTMLElement)) return current;
  const selectValue = next instanceof HTMLSelectElement ? next.value : undefined;
  motion.beforeDisclosure(current, next);
  motion.beforeValue(current, next);
  for (const attr of Array.from(current.attributes))
    if (!next.hasAttribute(attr.name)) current.removeAttribute(attr.name);
  for (const attr of Array.from(next.attributes))
    if (current.getAttribute(attr.name) !== attr.value) current.setAttribute(attr.name, attr.value);
  current.onclick = next.onclick;
  current.oninput = next.oninput;
  current.onchange = next.onchange;
  current.onkeydown = next.onkeydown;
  const old = Array.from(current.childNodes),
    desired = Array.from(next.childNodes),
    used = new Set<Node>();
  const keyed = new Map(old.flatMap((n) => (key(n) ? [[key(n)!, n] as const] : [])));
  let cursor: ChildNode | null = current.firstChild;
  for (const fresh of desired) {
    const k = key(fresh);
    let existing = k
      ? keyed.get(k)
      : cursor && !used.has(cursor) && compatible(cursor, fresh)
        ? cursor
        : undefined;
    if (existing && used.has(existing)) existing = undefined;
    if (existing && compatible(existing, fresh)) {
      const node = reconcile(existing, fresh, motion);
      used.add(node);
      if (node !== cursor) current.insertBefore(node, cursor);
      cursor = node.nextSibling;
    } else {
      current.insertBefore(fresh, cursor);
      motion.insert(fresh);
      used.add(fresh);
    }
  }
  for (const node of old) if (!used.has(node) && node.parentNode === current) node.remove();
  if (current instanceof HTMLInputElement && next instanceof HTMLInputElement) {
    if (current.value !== next.value) current.value = next.value;
    current.checked = next.checked;
  }
  if (
    current instanceof HTMLSelectElement &&
    selectValue !== undefined &&
    current.value !== selectValue
  )
    current.value = selectValue;
  if (current.dataset.follow === 'true') current.scrollTop = current.scrollHeight;
  return current;
}
export function mount(root: HTMLElement, next: HTMLElement, allowArrivals = true) {
  const first = root.firstElementChild;
  if (first && root.childElementCount === 1 && compatible(first, next)) {
    const motion = new MotionBatch(allowArrivals);
    reconcile(first, next, motion);
    motion.flush();
  } else root.replaceChildren(next);
}
