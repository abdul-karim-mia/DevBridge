/** Local Access editor model. Patches never grant a workspace implicitly. */
import type { Decision, Group, Rules, WorkspaceGrant } from '../policy';
export type OperationRule = Decision | 'inherit';
export interface AccessOperation {
  id: string;
  tool: string;
  group: Group;
  forceAsk: boolean;
  lockedReview?: boolean;
  description: string;
}
export interface AccessRoot {
  id: string;
  name: string;
  generation?: string;
  operations: AccessOperation[];
}
export interface AccessAgent {
  id: string;
  name: string;
  grants: Record<string, WorkspaceGrant>;
  turbo?: boolean;
  shellPermission?: Decision;
  turboShell?: boolean;
}
export interface AccessModel {
  revision: string;
  defaults: {
    rules: Rules;
    overrides: Record<string, Decision>;
    toolRules: Record<string, Decision>;
    reviewAllows?: string[];
  };
  shell: Decision;
  roots: AccessRoot[];
  agents: AccessAgent[];
  operations: AccessOperation[];
}
export interface AccessPatch {
  rules: Partial<Rules>;
  tools: Record<string, OperationRule>;
  operations: Record<string, OperationRule>;
  shell?: Decision;
  revokeRemembered?: string[];
  access?: 'allow' | 'block';
}
export const emptyPatch = (): AccessPatch => ({ rules: {}, tools: {}, operations: {} });
export const developerOperations = [
  'file.write',
  'file.patch',
  'project.test',
  'project.build',
  'project.lint',
  'project.typecheck',
  'git.commit',
] as const;
/** Apply one preset to known operations; never implicitly create workspace grants. */
export function presetPatch(name: string, rules: Rules, ops: AccessOperation[]): AccessPatch {
  return {
    rules: { ...rules },
    tools: Object.fromEntries(
      [...new Set(ops.map((op) => op.tool))].map((tool) => [tool, 'inherit']),
    ),
    operations: Object.fromEntries(
      ops.map((op) => [
        op.id,
        name === 'Developer' && !op.lockedReview && developerOperations.some((id) => id === op.id)
          ? 'allow'
          : 'inherit',
      ]),
    ),
  };
}
export const dirtyPatch = (p: AccessPatch) =>
  !!(
    Object.keys(p.rules).length ||
    Object.keys(p.tools).length ||
    Object.keys(p.operations).length ||
    p.shell ||
    p.revokeRemembered?.length ||
    p.access
  );
export function targets(m: AccessModel, scope: string, root: string) {
  if (scope === 'defaults') return [];
  return m.agents
    .filter((a) => scope === 'all' || a.id === scope)
    .flatMap((a) =>
      Object.entries(a.grants)
        .filter(([id]) => root === '*' || root === id)
        .map(([id, grant]) => ({ agent: a.id, root: id, grant })),
    );
}
export function accessOperations(m: AccessModel, scope: string, root: string) {
  if (scope === 'defaults') return m.operations;
  if (root !== '*') return m.roots.find((r) => r.id === root)?.operations || m.operations;
  // Use the actual selected workspace registries, not just the template.
  const selected = targets(m, scope, root);
  const combined = new Map<string, AccessOperation>();
  for (const t of selected)
    for (const op of m.roots.find((r) => r.id === t.root)?.operations || m.operations)
      combined.set(op.id, op);
  return combined.size ? [...combined.values()] : m.operations;
}
export function applyPatch(
  grant: Pick<
    WorkspaceGrant,
    'rules' | 'overrides' | 'toolRules' | 'rememberedPush' | 'reviewAllows' | 'rememberedCalls'
  >,
  patch: AccessPatch,
  ops: AccessOperation[],
) {
  const rules = { ...grant.rules, ...patch.rules };
  const overrides = { ...grant.overrides };
  const toolRules = { ...grant.toolRules };
  for (const [tool, rule] of Object.entries(patch.tools)) {
    if (!ops.some((o) => o.tool === tool)) continue;
    if (rule === 'inherit') delete toolRules[tool];
    else toolRules[tool] = rule;
  }
  const known = new Set(ops.map((o) => o.id));
  for (const [id, rule] of Object.entries(patch.operations)) {
    if (!known.has(id)) continue;
    if (rule === 'inherit') delete overrides[id];
    else overrides[id] = rule;
  }
  // An Access edit of the operation, action tool, or external limit clears the legacy special opt-in.
  const rememberedPush =
    grant.rememberedPush === true &&
    !Object.hasOwn(patch.operations, 'git.push') &&
    !Object.hasOwn(patch.tools, 'action') &&
    !Object.hasOwn(patch.rules, 'external');
  // Opt-ins apply only to known operations. Existing saved Allow rules do not silently disable review.
  const reviewAllows = new Set(grant.reviewAllows || []);
  for (const op of ops) {
    const changed = patch.operations[op.id] ?? patch.tools[op.tool];
    // Re-selecting an unchanged security ceiling must not erase previously approved operations.
    const limitChanged =
      Object.hasOwn(patch.rules, op.group) && rules[op.group] !== grant.rules[op.group];
    if (limitChanged || changed !== undefined) reviewAllows.delete(op.id);
    const explicit = overrides[op.id] ?? toolRules[op.tool];
    if (
      op.forceAsk &&
      !op.lockedReview &&
      (changed === 'allow' || (changed === 'inherit' && patch.tools[op.tool] === 'allow')) &&
      explicit === 'allow' &&
      rules[op.group] !== 'block' &&
      toolRules[op.tool] !== 'block'
    )
      reviewAllows.add(op.id);
  }
  const rememberedCalls = (grant.rememberedCalls || []).filter((key) => {
    const op = ops.find((o) => o.id === key.split(':')[0]);
    return (
      !!op &&
      !patch.revokeRemembered?.includes(key) &&
      !Object.hasOwn(patch.rules, op.group) &&
      !Object.hasOwn(patch.tools, op.tool) &&
      !Object.hasOwn(patch.operations, op.id)
    );
  });
  return {
    rules,
    overrides,
    toolRules,
    ...(rememberedCalls.length ? { rememberedCalls } : {}),
    reviewAllows: [...reviewAllows],
    ...(rememberedPush ? { rememberedPush: true } : {}),
  };
}
export function validatePatch(m: AccessModel, scope: string, root: string, patch: AccessPatch) {
  if (!dirtyPatch(patch)) throw Error('No permission changes');
  if (scope === 'defaults') {
    if (root !== '*' || patch.access || patch.revokeRemembered?.length)
      throw Error('Invalid default scope');
  } else {
    if (patch.shell)
      throw Error('The workspace-wide shell default and Deny ceiling are changed under Defaults');
    if (scope !== 'all' && !m.agents.some((a) => a.id === scope)) throw Error('Agent unavailable');
    if (root !== '*' && !m.roots.some((r) => r.id === root)) throw Error('Workspace unavailable');
    const selected = targets(m, scope, root);
    if (
      patch.revokeRemembered?.length &&
      (scope === 'all' ||
        root === '*' ||
        selected.length !== 1 ||
        patch.revokeRemembered.some((key) => !selected[0].grant.rememberedCalls?.includes(key)))
    )
      throw Error('Select the exact remembered approval in an existing workspace grant');
    if (patch.access) {
      if (scope === 'all' || root === '*')
        throw Error('Select one agent and workspace to change access');
      if (patch.access === 'allow' && !m.roots.find((r) => r.id === root)?.generation)
        throw Error('Workspace is not connected');
      if (patch.access === 'block' && !selected.length) throw Error('Workspace is already blocked');
    } else if (!selected.length) throw Error('No existing workspace grants in this selection');
  }
  const catalog = accessOperations(m, scope, root);
  const known = new Set(catalog.map((o) => o.id));
  if (Object.keys(patch.tools).some((tool) => !catalog.some((o) => o.tool === tool)))
    throw Error('Unknown tool group');
  if (Object.keys(patch.operations).some((id) => !known.has(id))) throw Error('Unknown operation');
}
/** Bulk control intentionally sets both security limits and tool rules. Never adds workspace grants. */
export function bulkPatch(
  p: AccessPatch,
  ops: AccessOperation[],
  decision: Decision,
  defaults: boolean,
): AccessPatch {
  return {
    ...p,
    rules: {
      read: decision,
      edit: decision,
      delete: decision,
      execute: decision,
      gitWrite: decision,
      external: decision,
    },
    tools: Object.fromEntries([...new Set(ops.map((o) => o.tool))].map((tool) => [tool, decision])),
    operations: Object.fromEntries(ops.map((o) => [o.id, 'inherit'])),
    ...(defaults ? { shell: decision } : {}),
  };
}
export function common<T extends string>(values: T[]): T | 'mixed' {
  return values.length && values.every((v) => v === values[0]) ? values[0] : 'mixed';
}
export const operationDependencies: Record<string, string[]> = {
  'file.write': ['file.replaceMany'],
  'file.editMany': ['file.replaceMany'],
  'file.editLines': ['file.replaceMany'],
  'file.patch': ['file.replaceMany'],
  'file.changeSet': ['file.replaceMany', 'file.create', 'file.delete'],
  'directory.delete': ['directory.planDelete', 'file.delete'],
  'checkpoint.restoreChanges': [
    'file.replaceMany',
    'file.create',
    'file.delete',
    'directory.create',
    'directory.delete',
  ],
  'checkpoint.restore': ['file.replaceMany'],
  'server.stop': ['job.stop'],
  'http.authorizedRequest': ['http.request', 'server.authorizedList'],
};
/** A compound operation cannot weaken its underlying operation's policy. */
export function withDependencies(
  id: string,
  own: Decision,
  lookup: (id: string) => Decision,
): Decision {
  const rules = [own, ...(operationDependencies[id] || []).map(lookup)];
  return rules.includes('block') ? 'block' : rules.includes('ask') ? 'ask' : 'allow';
}
export function grantDecision(
  ops: AccessOperation[],
  grant: Pick<
    WorkspaceGrant,
    'rules' | 'overrides' | 'toolRules' | 'rememberedPush' | 'reviewAllows'
  >,
  shell: Decision,
  id: string,
  turbo = false,
): Decision {
  const op = ops.find((o) => o.id === id);
  if (!op) return 'block';
  return withDependencies(
    id,
    effectiveRule(
      op,
      grant.overrides?.[id] ?? 'inherit',
      grant.rules[op.group],
      shell,
      grant.toolRules?.[op.tool] ?? 'inherit',
      grant.rememberedPush === true,
      grant.reviewAllows?.includes(id) === true,
      turbo,
    ),
    (dep) => grantDecision(ops, grant, shell, dep, turbo),
  );
}
export function permissionReason(
  op: AccessOperation,
  grant: Pick<
    WorkspaceGrant,
    'rules' | 'overrides' | 'toolRules' | 'rememberedPush' | 'reviewAllows'
  >,
  shell: Decision,
  ops: AccessOperation[],
  turbo = false,
): string {
  if (turbo) {
    if (op.id === 'command.shell' && shell !== 'allow') return 'Effective shell policy: ' + shell;
    if (op.lockedReview) return 'Standalone-folder review required';
    const deps = (operationDependencies[op.id] || []).filter(
      (id) => grantDecision(ops, grant, shell, id, true) !== 'allow',
    );
    return deps.length ? 'Underlying permission: ' + deps.join(', ') : 'Turbo Mode';
  }
  if (grant.rules[op.group] === 'block') return 'Security limit denies access';
  if (grant.toolRules?.[op.tool] === 'block') return 'Tool group denies access';
  if (grant.overrides?.[op.id] === 'block') return 'Operation denied';
  if (op.id === 'command.shell' && shell !== 'allow') return 'Effective shell policy: ' + shell;
  if (op.lockedReview) return 'Standalone-folder review required';
  const deps = (operationDependencies[op.id] || []).filter(
    (id) => grantDecision(ops, grant, shell, id) !== 'allow',
  );
  if (deps.length)
    return (
      'Underlying permission: ' +
      deps.map((id) => id + ' (' + grantDecision(ops, grant, shell, id) + ')').join(', ')
    );
  if (grant.overrides?.[op.id] === 'ask') return 'Operation explicitly set to Ask';
  if (!grant.overrides?.[op.id] && grant.toolRules?.[op.tool] === 'ask')
    return 'Tool group set to Ask';
  if (op.forceAsk && grantDecision(ops, grant, shell, op.id) === 'ask')
    return 'Default review; choose explicit Allow and save';
  return 'Inherited or configured permission';
}
/** Global Deny is a ceiling; other global values are defaults for legacy/inherited agents. */
export function agentShellDecision(
  global: Decision,
  agent?: { shellPermission?: Decision; turbo?: boolean; turboShell?: boolean },
): Decision {
  if (global === 'block') return 'block';
  if (agent?.shellPermission !== undefined)
    return agent.shellPermission === 'allow' || agent.shellPermission === 'ask'
      ? agent.shellPermission
      : 'block';
  return agent?.turbo === true && agent.turboShell === true ? 'allow' : global;
}
export function effectiveRule(
  op: AccessOperation,
  rule: OperationRule,
  base: Decision,
  shell: Decision,
  toolRule: OperationRule = 'inherit',
  rememberedPush = false,
  reviewAllowed = false,
  turbo = false,
): Decision {
  // Explicit local Turbo opt-in overlays saved rules without changing them.
  // The resolved agent shell policy and mandatory standalone reviews are never overridden.
  if (turbo) return op.id === 'command.shell' ? shell : op.lockedReview ? 'ask' : 'allow';
  if (base === 'block' || toolRule === 'block' || rule === 'block') return 'block';
  const explicit = rule !== 'inherit' ? rule : toolRule;
  if (op.id === 'command.shell') {
    if (shell === 'block') return 'block';
    return shell !== 'allow' || explicit === 'ask' ? 'ask' : 'allow';
  }
  if (
    op.lockedReview ||
    (op.forceAsk &&
      !(
        explicit === 'allow' &&
        (reviewAllowed || (op.id === 'git.push' && rememberedPush && rule === 'allow'))
      ))
  )
    return 'ask';
  if (op.id.startsWith('job.') && explicit === 'inherit') return 'allow';
  return explicit === 'inherit' ? base : explicit;
}
