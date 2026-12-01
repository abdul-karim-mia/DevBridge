export const NGROK_SECRET = 'devbridge.ngrok.authtoken';
export const NGROK_CONFIG = 'version: 3\nagent:\n  web_addr: false\n  remote_management: false\n';
interface SecretStore {
  get(key: string): Thenable<string | undefined>;
  store(key: string, value: string): Thenable<void>;
  delete(key: string): Thenable<void>;
}
export function validateAuthtoken(value: string) {
  const token = value.trim();
  if (token.length < 16 || token.length > 4096 || !/^[A-Za-z0-9_-]+$/.test(token))
    throw Error('Enter a valid ngrok Authtoken (not the entire terminal command or an API key).');
  return token;
}
/** Manage the provider token in VS Code SecretStorage rather than project files. */
export async function updateNgrokSecret(store: SecretStore, mode: string, value: string) {
  if (mode === 'replace') await store.store(NGROK_SECRET, validateAuthtoken(value));
  else if (mode === 'remove') await store.delete(NGROK_SECRET);
  else if (mode !== 'keep') throw Error('Invalid credential action');
}
/** Construct the ngrok subprocess environment without persisting authentication in project configuration. */
export function ngrokEnvironment(base: NodeJS.ProcessEnv, token?: string): NodeJS.ProcessEnv {
  const env = { ...base };
  if (token) {
    for (const key of Object.keys(env))
      if (key.toUpperCase() === 'NGROK_AUTHTOKEN' || key.toUpperCase() === 'NGROK_API_KEY')
        delete env[key];
    env.NGROK_AUTHTOKEN = token;
  }
  return env;
}
