/** Lightweight platform and reviewed operation contract. Validation schemas are created only on demand. */
import { z } from 'zod';

declare const __DEVBRIDGE_CUA_GUARD__: string;
declare const __DEVBRIDGE_CUA_MAC_GUARD__: string;
const nativeMac = (platform: string, arch: string) =>
  platform === 'darwin' && (arch === 'arm64' || arch === 'x64');
// Only an explicitly compiled native development package can enter this preview.
// Production/universal packages never contain the macOS guard yet.
export const cuaMacPreview =
  nativeMac(process.platform, process.arch) &&
  typeof __DEVBRIDGE_CUA_MAC_GUARD__ !== 'undefined' &&
  !!__DEVBRIDGE_CUA_MAC_GUARD__;
export const cuaSupportedPlatform = (
  platform = process.platform,
  arch = process.arch,
  macPreview = cuaMacPreview,
) => (platform === 'win32' && arch === 'x64') || (macPreview && nativeMac(platform, arch));
export const selectCuaProvider = (
  hasGuard: boolean,
  platform = process.platform,
  arch = process.arch,
  macPreview = false,
) =>
  (hasGuard && platform === 'win32' && arch === 'x64') || (macPreview && nativeMac(platform, arch));
export const cuaEnabled = selectCuaProvider(
  typeof __DEVBRIDGE_CUA_GUARD__ !== 'undefined' && !!__DEVBRIDGE_CUA_GUARD__,
  process.platform,
  process.arch,
  cuaMacPreview,
);

function createSchemas() {
  const positiveInt = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
  const pixel = z.number().finite().min(0).max(16384);
  const exactWindow = z.object({ pid: positiveInt, window_id: positiveInt });
  const token = z.string().regex(/^db[0-9a-f]{16}_s[0-9a-f]{1,32}:\d{1,8}$/i);
  const revision = positiveInt.optional();
  const input = exactWindow.extend({
    delivery_mode: z.enum(['background', 'foreground']).default('background'),
    element_token: token.optional(),
    ui_tree_revision: revision,
    x: pixel.optional(),
    y: pixel.optional(),
  });
  const validPoint = (a: { element_token?: string; x?: number; y?: number }) =>
    a.element_token
      ? a.x === undefined && a.y === undefined
      : a.x !== undefined && a.y !== undefined;
  const readWindow = exactWindow
    .extend({
      include_accessibility_tree: z.boolean().default(true),
      include_screenshot: z.boolean().default(true),
      max_elements: z.number().int().min(1).max(250).default(150),
      max_depth: z.number().int().min(1).max(25).optional(),
      max_image_dimension: z.number().int().min(320).max(1536).default(1024),
      timeout_ms: z.number().int().min(100).max(5000).default(2000),
      query: z.string().max(200).optional(),
      tree_format: z.literal('markdown').default('markdown'),
    })
    .strict()
    .refine(
      (a) => a.include_screenshot || a.include_accessibility_tree,
      'Select at least one observation',
    );
  const schemas = {
    list_apps: z.object({}).strict(),
    list_windows: z
      .object({
        pid: positiveInt.optional(),
        app: z.string().min(1).max(150).optional(),
        on_screen_only: z.boolean().optional(),
      })
      .strict(),
    check_permissions: z.object({}).strict(),
    get_screen_size: z.object({}).strict(),
    get_cursor_position: z.object({}).strict(),
    get_window_state: readWindow,
    click: input
      .extend({
        button: z.enum(['left', 'right', 'middle']).default('left'),
        count: z.number().int().min(1).max(3).default(1),
      })
      .strict()
      .refine(validPoint, 'Supply a snapshot element token or both window-local pixel coordinates'),
    type_text: input
      .extend({ text: z.string().min(1).max(2000), literal: z.literal(true).default(true) })
      .strict()
      .refine(validPoint, 'Supply a snapshot element token or both window-local pixel coordinates'),
    set_value: exactWindow
      .extend({
        delivery_mode: z.enum(['background', 'foreground']).default('background'),
        element_token: token,
        ui_tree_revision: revision,
        value: z.string().max(2000),
      })
      .strict(),
    press_key: input
      .extend({
        key: z.string().min(1).max(50),
        modifiers: z
          .array(z.enum(['ctrl', 'alt', 'shift', 'cmd', 'control', 'meta', 'win']))
          .max(4)
          .optional(),
      })
      .strict()
      .refine(validPoint, 'Supply a snapshot element token or both window-local pixel coordinates'),
    scroll: input
      .extend({
        direction: z.enum(['up', 'down', 'left', 'right']),
        by: z.enum(['line', 'page']).optional(),
        amount: z.number().int().min(1).max(10).default(1),
      })
      .strict()
      .refine(validPoint, 'Supply a snapshot element token or both window-local pixel coordinates'),
  } as const;
  return schemas;
}
export type CuaOperation = keyof ReturnType<typeof createSchemas>;
const reviewed: Record<CuaOperation, true> = {
  list_apps: true,
  list_windows: true,
  check_permissions: true,
  get_screen_size: true,
  get_cursor_position: true,
  get_window_state: true,
  click: true,
  type_text: true,
  set_value: true,
  press_key: true,
  scroll: true,
};
export const cuaOperations = Object.keys(reviewed) as CuaOperation[];
let schemas: ReturnType<typeof createSchemas> | undefined;
const getSchemas = () => (schemas ??= createSchemas());
export const cuaInputs = new Set<string>([
  'click',
  'type_text',
  'set_value',
  'press_key',
  'scroll',
]);
export function isCuaOperation(name: string): name is CuaOperation {
  return Object.hasOwn(reviewed, name);
}
export function cuaForeground(name: string, args?: Record<string, unknown>) {
  return cuaInputs.has(name) && args?.delivery_mode === 'foreground';
}
export function normalizeCuaArgs(
  name: string,
  args: Record<string, unknown>,
): Record<string, unknown> {
  if (!isCuaOperation(name)) throw Error('Unreviewed Cua operation');
  const parsed = getSchemas()[name].safeParse(args);
  if (!parsed.success)
    throw Error(
      'Invalid Cua arguments: ' +
        parsed.error.issues
          .map((i) => i.path.join('.') + ': ' + i.message)
          .join('; ')
          .slice(0, 900),
    );
  return parsed.data as Record<string, unknown>;
}
/** Upstream defense-in-depth. Host additionally validates exact targets, snapshots and approvals. */
export function cuaPolicy() {
  return 'allow:\n  tools:\n' + cuaOperations.map((name) => '    - ' + name + '\n').join('');
}
/** Use local strict schemas in discovery, not the broader upstream schema. */
export function cuaSchema(name: CuaOperation) {
  // Zod v4 outputs plain JSON Schema, defaults included. The host also applies refinements.
  const schema = z.toJSONSchema(getSchemas()[name], { io: 'input' });
  return { ...schema, additionalProperties: false };
}
