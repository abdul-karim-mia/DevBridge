const vscode = require('vscode');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');

exports.run = async () => {
  const extension = vscode.extensions.getExtension('akmia51.devbridge');
  assert.ok(extension);
  await extension.activate();
  const start = performance.getEntriesByName('devbridge.activation.start').at(-1);
  const end = performance.getEntriesByName('devbridge.activation.end').at(-1);
  assert.ok(start && end, 'Activation timing requires DEVBRIDGE_STARTUP_BENCHMARK=1');
  const samples = [];
  for (let i = 0; i < 3; i++) {
    await delay(2000);
    const memory = process.memoryUsage();
    samples.push({ rssMiB: memory.rss / 1048576, heapUsedMiB: memory.heapUsed / 1048576 });
  }
  console.log(
    'DEVBRIDGE_STARTUP_RESULT ' +
      JSON.stringify({
        activationMs: end.startTime - start.startTime,
        idleSamples: samples,
        vscode: vscode.version,
        platform: process.platform,
        arch: process.arch,
      }),
  );
};
