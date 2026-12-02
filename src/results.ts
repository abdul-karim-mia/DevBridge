import { randomUUID } from 'node:crypto';
import { redact } from './policy';
import type { RetentionBudget } from './core/retention';
interface Stored {
  owner: string;
  operation: string;
  text: string;
  expires: number;
  partial: boolean;
  release?: () => void;
}
const MAX_TOTAL = 4_000_000,
  MAX_ITEM = 500_000;
/** Bounded, expiring response pages scoped to their originating owner. */
export class Results {
  private items = new Map<string, Stored>();
  private size = 0;
  constructor(private budget?: RetentionBudget) {}
  private remove(id: string) {
    const item = this.items.get(id);
    if (item) {
      this.size -= item.text.length;
      item.release?.();
      this.items.delete(id);
    }
  }
  clear(owner?: string) {
    for (const [id, item] of this.items) if (!owner || item.owner === owner) this.remove(id);
  }
  private sweep() {
    for (const [id, item] of this.items) if (item.expires <= Date.now()) this.remove(id);
  }
  serialize(value: unknown) {
    return JSON.stringify(value ?? null, (_key, v) => (typeof v === 'string' ? redact(v) : v));
  }
  /** Store oversized serialized results under a short-lived ID, evicting old entries to enforce limits. */
  format(owner: string, operation: string, value: unknown, max: number) {
    const text = this.serialize(value);
    if (text.length <= max) return text;
    this.sweep();
    const saved = text.slice(0, MAX_ITEM);
    while (this.size + saved.length > MAX_TOTAL || this.items.size >= 100) {
      const first = this.items.keys().next().value;
      if (!first) break;
      this.remove(first);
    }
    const id = randomUUID();
    this.items.set(id, {
      owner,
      operation,
      text: saved,
      expires: Date.now() + 300000,
      partial: saved.length < text.length,
      release: this.budget?.reserve(saved.length * 2 + 256, () => this.remove(id)),
    });
    this.size += saved.length;
    return JSON.stringify(this.page(owner, id, 0, max));
  }
  operation(owner: string, id: string) {
    this.sweep();
    const item = this.items.get(id);
    if (!item || item.owner !== owner) throw Error('Result unavailable or expired');
    return item.operation;
  }
  /** Validate ownership and expiration before returning a slice that fits the serialized response budget. */
  page(owner: string, id: string, offset: number, max: number) {
    this.operation(owner, id);
    const item = this.items.get(id)!;
    if (offset > item.text.length) throw Error('Offset outside result');
    let end = Math.min(item.text.length, offset + Math.max(1, max - 250));
    const make = () => ({
      resultId: id,
      encoding: 'json-text',
      offset,
      nextOffset: end < item.text.length ? end : null,
      totalChars: item.text.length,
      partial: item.partial,
      text: item.text.slice(offset, end),
    });
    let page = make();
    while (JSON.stringify(page).length > max && end > offset + 1) {
      end = offset + Math.max(1, Math.floor((end - offset) * 0.75));
      page = make();
    }
    return page;
  }
}
