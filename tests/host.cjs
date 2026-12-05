const vscode = require('vscode');
const assert = require('node:assert/strict');
exports.run = async () => {
  const extension = vscode.extensions.getExtension('akmia51.devbridge');
  assert.ok(extension);
  await extension.activate();
  assert.ok(extension.isActive);
  const groups = extension.packageJSON.contributes.configuration;
  assert.equal(groups.length, 5);
  const settings = vscode.workspace.getConfiguration('devbridge');
  const properties = groups.flatMap((group) => Object.entries(group.properties));
  assert.equal(properties.length, 18);
  assert.equal(new Set(properties.map(([key]) => key)).size, 18);
  for (const [key, schema] of properties) {
    assert.deepEqual(settings.inspect(key.slice('devbridge.'.length)).defaultValue, schema.default);
  }
  const commands = await vscode.commands.getCommands(true);
  for (const command of [
    'devbridge.connect',
    'devbridge.toggleGateway',
    'devbridge.quickActions',
    'devbridge.automation',
    'devbridge.copyEndpoint',
    'devbridge.connectAgent',
    'devbridge.openSettings',
    'devbridge.localServices',
    'devbridge.prepareUninstall',
    'devbridge.openActivity',
    'devbridge.openOutput',
    'devbridge.connectionSetup',
    'devbridge.openControlCenter',
    'devbridge.restart',
    'devbridge.disconnect',
    'devbridge.permissions',
    'devbridge.agents',
    'devbridge.workspaces',
    'devbridge.shareGateway',
    'devbridge.joinGateway',
  ])
    assert.ok(commands.includes(command));
  await vscode.commands.executeCommand('workbench.view.extension.devbridge');
  await vscode.commands.executeCommand('devbridge.permissions');
  await vscode.commands.executeCommand('devbridge.openControlCenter');
  const clipboard = await vscode.env.clipboard.readText();
  let endpoint;
  try {
    endpoint = await vscode.commands.executeCommand('devbridge.toggleGateway');
    assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    const unauthorized = await fetch(endpoint, { method: 'POST' });
    assert.equal(unauthorized.status, 401);
    assert.equal(unauthorized.headers.get('www-authenticate'), 'Bearer');
    const removed = await fetch(new URL('/.well-known/oauth-protected-resource/mcp', endpoint));
    assert.equal(removed.status, 404);
  } finally {
    if (endpoint) await vscode.commands.executeCommand('devbridge.toggleGateway');
    // Ensure cleanup even if the test failed before the gateway started.
    await vscode.commands.executeCommand('devbridge.disconnect');
    await vscode.env.clipboard.writeText(clipboard);
  }
  await assert.rejects(fetch(endpoint, { method: 'POST' }));
  console.log(
    'DevBridge extension host: activation, sidebar command, localhost transport probe, bearer challenge and disconnect passed',
  );
};
