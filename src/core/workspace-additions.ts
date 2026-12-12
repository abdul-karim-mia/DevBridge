/** Serialize local consent without delaying folder-removal authorization checks. */
/** A live gateway can remain available while its next project root awaits consent. */
export function shouldDisconnectWhenNoWorkspaces(registeredRoots: number, pendingFolders: number) {
  return registeredRoots === 0 && pendingFolders === 0;
}

export class WorkspaceAdditions<T> {
  private revision = 0;
  private pending = new Map<string, T>();
  private tail: Promise<void> = Promise.resolve();
  constructor(private readonly key: (folder: T) => string) {}
  change(added: readonly T[], removed: readonly T[]) {
    ++this.revision;
    for (const folder of removed) this.pending.delete(this.key(folder));
    for (const folder of added) this.pending.set(this.key(folder), folder);
  }
  snapshot() {
    return { revision: this.revision, folders: [...this.pending.values()] };
  }
  current(revision: number) {
    return revision === this.revision;
  }
  finish(revision: number) {
    if (this.current(revision)) this.pending.clear();
  }
  clear() {
    ++this.revision;
    this.pending.clear();
  }
  enqueue<R>(task: () => Promise<R>): Promise<R> {
    const work = this.tail.then(task);
    this.tail = work.then(
      () => {},
      () => {},
    );
    return work;
  }
}
