import { Worker } from 'node:worker_threads';

/** Glob matching with bounded O(pattern ? path) work, without regex backtracking. */
export function globMatcher(glob: string, ignoreCase = process.platform === 'win32') {
  let pattern = glob.replace(/\\/g, '/').replace(/^\.\//, '');
  if (ignoreCase) pattern = pattern.toLowerCase();
  const tokens: string[] = [];
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === '*' && pattern[i + 1] === '*') {
      if (pattern[i + 2] === '/') {
        tokens.push('**/');
        i += 2;
      } else {
        tokens.push('**');
        i++;
      }
    } else tokens.push(pattern[i]);
  }
  return {
    test(input: string) {
      const value = ignoreCase ? input.toLowerCase() : input;
      let previous = new Uint8Array(value.length + 1);
      previous[0] = 1;
      for (const token of tokens) {
        const next = new Uint8Array(value.length + 1);
        if (token === '*' || token === '**') {
          next[0] = previous[0];
          for (let j = 1; j <= value.length; j++)
            next[j] =
              previous[j] || (next[j - 1] && (token === '**' || value[j - 1] !== '/') ? 1 : 0);
        } else if (token === '**/') {
          let seen = 0;
          next[0] = previous[0];
          for (let j = 1; j <= value.length; j++) {
            seen |= previous[j - 1];
            next[j] = previous[j] || (seen && value[j - 1] === '/' ? 1 : 0);
          }
        } else
          for (let j = 1; j <= value.length; j++)
            next[j] =
              previous[j - 1] && (token === '?' ? value[j - 1] !== '/' : token === value[j - 1])
                ? 1
                : 0;
        previous = next;
      }
      return previous[value.length] === 1;
    },
  };
}

const workerSource = `
const {parentPort,workerData}=require('node:worker_threads');
let pattern;
try { pattern=new RegExp(workerData.query,workerData.flags); }
catch(e){parentPort.postMessage({error:'Invalid regex: '+e.message});}
if(pattern) parentPort.on('message',({lines,limit})=>{
  const hits=[];
  for(let i=0;i<lines.length&&hits.length<limit;i++)if(pattern.test(lines[i]))hits.push(i);
  parentPort.postMessage({hits});
});
`;
let workers = 0;
/** Run caller-provided regular expressions in resource-limited workers to bound expensive matches. */
export class RegexSearch {
  private worker: Worker;
  private closed = false;
  private exited = false;
  private pending = false;
  private deadline: number;
  constructor(query: string, caseSensitive: boolean, timeoutMs = 3000) {
    if (workers >= 2) throw Error('Regex search capacity reached; retry later');
    // Validate syntax without evaluating the pattern on the extension thread.
    new RegExp(query, caseSensitive ? '' : 'i');
    this.deadline = Date.now() + timeoutMs;
    this.worker = new Worker(workerSource, {
      eval: true,
      workerData: { query, flags: caseSensitive ? '' : 'i' },
      resourceLimits: { maxOldGenerationSizeMb: 32, maxYoungGenerationSizeMb: 8 },
    });
    workers++;
    this.worker.on('error', () => {}); // scan reports errors; never crash the extension host
    this.worker.once('exit', () => {
      this.exited = true;
    });
  }
  async scan(lines: string[], limit: number, signal?: AbortSignal): Promise<number[]> {
    if (this.closed || this.pending) throw Error('Regex search unavailable');
    if (this.exited) {
      void this.close();
      throw Error('Regex worker stopped');
    }
    signal?.throwIfAborted();
    const remaining = this.deadline - Date.now();
    if (remaining <= 0) throw Error('Regex search timed out');
    this.pending = true;
    return new Promise<number[]>((resolve, reject) => {
      const finish = (error?: Error, hits?: number[]) => {
        clearTimeout(timer);
        this.worker.off('message', message);
        this.worker.off('error', failed);
        this.worker.off('exit', exited);
        signal?.removeEventListener('abort', cancel);
        this.pending = false;
        if (error) {
          void this.close();
          reject(error);
        } else resolve(hits || []);
      };
      const message = (result: { error?: string; hits?: number[] }) =>
        finish(result.error ? Error(result.error) : undefined, result.hits);
      const failed = () => finish(Error('Regex worker failed'));
      const exited = () => finish(Error('Regex worker stopped'));
      const cancel = () => finish(Error('Request cancelled'));
      const timer = setTimeout(() => finish(Error('Regex search timed out')), remaining);
      this.worker.once('message', message);
      this.worker.once('error', failed);
      this.worker.once('exit', exited);
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) {
        cancel();
        return;
      }
      try {
        this.worker.postMessage({ lines, limit });
      } catch {
        failed();
      }
    });
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    try {
      await this.worker.terminate();
    } finally {
      workers--;
    }
  }
}
