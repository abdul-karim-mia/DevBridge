export type EnvironmentMode = 'minimal' | 'project' | 'inherited';
const essentials = new Set([
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'WINDIR',
  'COMSPEC',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'TMP',
  'TEMP',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'SHELL',
  'USER',
  'LOGNAME',
  'TERM',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'SYSTEMDRIVE',
]);
export function executionEnvironment(
  mode: EnvironmentMode,
  allowed: string[],
  source: NodeJS.ProcessEnv = process.env,
) {
  if (mode === 'inherited') return { ...source };
  const names = new Set(
    mode === 'project'
      ? allowed
          .filter((n) => /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(n))
          .map((n) => (process.platform === 'win32' ? n.toUpperCase() : n))
      : [],
  );
  return Object.fromEntries(
    Object.entries(source).filter(
      ([key, v]) =>
        v !== undefined &&
        (essentials.has(key.toUpperCase()) ||
          names.has(process.platform === 'win32' ? key.toUpperCase() : key)),
    ),
  );
}
