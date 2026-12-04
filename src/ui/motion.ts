/** Presentation-only motion. Never defer authorization, focus, or host messages. */
const layoutAnimations = new WeakMap<HTMLElement, Animation>();
function timing(kind: 'arrival' | 'disclosure' | 'enter' | 'feedback', fallback: number) {
  const style = getComputedStyle(document.documentElement);
  const duration = Number.parseFloat(style.getPropertyValue('--motion-' + kind));
  return {
    duration: Number.isFinite(duration) && duration > 0 ? duration : fallback,
    easing: style.getPropertyValue('--motion-ease').trim() || 'cubic-bezier(0.25, 0.6, 0.25, 1)',
  };
}
function trackLayout(node: HTMLElement, animation: Animation) {
  layoutAnimations.set(node, animation);
  const clear = () => {
    if (layoutAnimations.get(node) === animation) layoutAnimations.delete(node);
  };
  animation.addEventListener('finish', clear, { once: true });
  animation.addEventListener('cancel', clear, { once: true });
}
export const motionEnabled = () =>
  !window.matchMedia('(prefers-reduced-motion: reduce)').matches &&
  !document.hidden &&
  typeof Element.prototype.animate === 'function';

export function motionMark<T extends HTMLElement>(
  node: T,
  kind: 'arrival' | 'presence' | 'page',
): T {
  node.dataset.motion = kind;
  return node;
}
export function motionDisclosure<T extends HTMLElement>(node: T, open: boolean): T {
  node.dataset.motionOpen = String(open);
  return node;
}
export function motionValue<T extends HTMLElement>(node: T): T {
  const value = node.textContent || '';
  if (!/^\d+$/.test(value)) {
    node.dataset.motionValue = value;
    return node;
  }
  node.classList.add('rolling-counter');
  node.setAttribute('aria-label', value);
  const accessible = document.createElement('span');
  accessible.className = 'counter-text';
  accessible.textContent = value;
  const digits = document.createElement('span');
  digits.className = 'counter-digits';
  digits.setAttribute('aria-hidden', 'true');
  for (const [index, digit] of Array.from(value).entries()) {
    const slot = document.createElement('span');
    slot.className = 'counter-slot';
    slot.dataset.key = 'digit-' + (value.length - index - 1);
    const reel = document.createElement('span');
    reel.className = 'counter-reel';
    reel.dataset.value = digit;
    for (let n = 0; n < 10; n++) {
      const cell = document.createElement('span');
      cell.dataset.digit = String(n);
      reel.append(cell);
    }
    slot.append(reel);
    digits.append(slot);
  }
  node.replaceChildren(accessible, digits);
  return node;
}
export function revealField(node: HTMLElement) {
  if (!motionEnabled() || !node.isConnected) return;
  node.animate(
    [
      { opacity: 0, transform: 'translateY(-5px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ],
    timing('enter', 240),
  );
}
function heightFrame(height: number): Keyframe {
  return { height: height + 'px', overflow: 'hidden', boxSizing: 'border-box' };
}
/** One bounded batch per render. Retained nodes never replay their entrance. */
export class MotionBatch {
  private inserted: HTMLElement[] = [];
  private resized: { node: HTMLElement; from: number }[] = [];
  private enabled = motionEnabled();
  private changedValues: HTMLElement[] = [];
  constructor(private readonly allowArrivals = true) {}
  beforeValue(current: HTMLElement, next: HTMLElement) {
    if (
      this.enabled &&
      next.dataset.motionValue !== undefined &&
      current.dataset.motionValue !== next.dataset.motionValue
    )
      this.changedValues.push(current);
  }
  insert(node: Node) {
    if (this.enabled && node instanceof HTMLElement && node.dataset.motion)
      this.inserted.push(node);
  }
  beforeDisclosure(current: HTMLElement, next: HTMLElement) {
    if (
      !this.enabled ||
      current.dataset.motionOpen === undefined ||
      current.dataset.motionOpen === next.dataset.motionOpen
    )
      return;
    const from = current.getBoundingClientRect().height;
    layoutAnimations.get(current)?.cancel();
    this.resized.push({ node: current, from });
  }
  flush() {
    if (!this.enabled) return;
    // Measure before starting any animations. Skip mass changes such as search results.
    const arrivals = this.allowArrivals
      ? this.inserted.filter((n) => n.dataset.motion === 'arrival' && n.isConnected)
      : [];
    const sizes =
      arrivals.length <= 4 ? arrivals.map((node) => ({ node, height: node.offsetHeight })) : [];
    const disclosures = this.resized
      .filter((x) => x.node.isConnected)
      .map((x) => ({ ...x, to: x.node.offsetHeight }));
    for (const node of this.inserted) {
      if (!node.isConnected || node.dataset.motion === 'arrival') continue;
      if (node.dataset.motion === 'page' || node.dataset.motion === 'presence')
        node.animate(
          [
            { opacity: 0, transform: 'translateY(8px)' },
            { opacity: 1, transform: 'translateY(0)' },
          ],
          timing('enter', 240),
        );
    }
    for (const { node, height } of sizes) {
      if (
        !height ||
        node.getBoundingClientRect().bottom < 0 ||
        disclosures.some((x) => x.node.contains(node))
      )
        continue;
      // Avoid changing layout above a reader's scroll anchor during a live update.
      const layout = window.scrollY === 0;
      const animation = node.animate(
        [
          { ...(layout ? heightFrame(0) : {}), opacity: 0, transform: 'translateY(-24px)' },
          { ...(layout ? heightFrame(height) : {}), opacity: 1, transform: 'translateY(0)' },
        ],
        timing('arrival', 440),
      );
      if (layout) trackLayout(node, animation);
    }
    for (const node of this.changedValues.length <= 8 ? this.changedValues : []) {
      if (node.isConnected)
        node.animate([{ opacity: 0.7 }, { opacity: 1 }], timing('feedback', 160));
    }
    for (const { node, from, to } of disclosures.length <= 4 ? disclosures : []) {
      if (
        !from ||
        !to ||
        Math.abs(from - to) < 2 ||
        disclosures.some((x) => x.node !== node && x.node.contains(node))
      )
        continue;
      trackLayout(
        node,
        node.animate([heightFrame(from), heightFrame(to)], timing('disclosure', 300)),
      );
    }
  }
}
