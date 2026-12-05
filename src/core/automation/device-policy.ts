/** Shared device metadata and grant checks; no sidecar runtime dependencies. */
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DeviceGrant } from '../../policy';
import type { Engine } from './installer';
import { cuaVersion } from './cua-artifacts';
import { cuaMacPreview, cuaOperations, cuaForeground, isCuaOperation } from './cua-contract';

const browserTools = new Set([
  'browser_navigate',
  'browser_navigate_back',
  'browser_snapshot',
  'browser_click',
  'browser_type',
  'browser_fill_form',
  'browser_hover',
  'browser_select_option',
  'browser_press_key',
  'browser_tabs',
  'browser_take_screenshot',
  'browser_wait_for',
  'browser_resize',
  'browser_close',
  'browser_handle_dialog',
]);
export function computerGrantProvider(macPreview = cuaMacPreview) {
  return 'cua-' + cuaVersion + (macPreview ? '-mac-preview' : '');
}
export function deviceGrantMatches(
  engine: Engine,
  grant: DeviceGrant | undefined,
  macPreview = cuaMacPreview,
) {
  return (
    !!grant &&
    (engine === 'browser'
      ? grant.provider === undefined
      : grant.provider === computerGrantProvider(macPreview))
  );
}
export function cuaGrantBlocked(storage: string, agent: string) {
  if (!/^[a-zA-Z0-9_-]{1,100}$/.test(agent)) return true;
  const dir = join(storage, 'sessions', 'computer', agent);
  const armed = join(dir, 'authorization-armed');
  try {
    const stat = lstatSync(armed);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== 36) return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
  try {
    const id = readFileSync(armed, 'utf8');
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id)) return true;
    const receipt = join(dir, 'authorization-clean');
    const stat = lstatSync(receipt);
    return (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.size !== 36 ||
      readFileSync(receipt, 'utf8') !== id
    );
  } catch {
    return true;
  }
}
export function cuaInputPermission(
  rule: 'allow' | 'ask' | 'block',
  name: string,
  args?: Record<string, unknown>,
  macPreview = cuaMacPreview,
): 'allow' | 'ask' | 'block' {
  if (rule === 'block') return rule;
  if (macPreview && cuaForeground(name, args)) return 'block';
  return cuaForeground(name, args) ? 'ask' : rule;
}
export function automationOperations(engine: Engine): string[] {
  return engine === 'computer' ? [...cuaOperations] : [...browserTools];
}
export function permittedUpstreamTool(engine: Engine, name: string): boolean {
  return engine === 'computer' ? isCuaOperation(name) : browserTools.has(name);
}
