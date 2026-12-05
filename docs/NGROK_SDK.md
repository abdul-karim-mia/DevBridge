# Experimental native ngrok adapter

The verified managed ngrok CLI is the default provider implementation. DevBridge also includes an opt-in adapter for the official native JavaScript SDK, pinned to @ngrok/ngrok 1.8.1. The native package itself is not bundled in the VSIX.

## Configuration

Install the official package in a trusted directory outside any authorized workspace:

```sh
npm install --prefix <trusted-directory> --ignore-scripts --save-exact @ngrok/ngrok@1.8.1
```

Set the machine-level devbridge.ngrokSdkPath to the absolute path of that directory's node_modules/@ngrok/ngrok package. The adapter checks identity/version and rejects packages inside opened roots. This setting selects executable local code, equivalent to choosing an external CLI: verify package provenance, integrity and dependencies, and never use agent-writable or untrusted locations.

Configure ngrok with a saved SecretStorage authtoken and stable HTTPS hostname, then connect manually. Remote consent, endpoint verification and MCP probes still apply. Native mode uses the exact hostname; it does not silently take over a conflict, switch to a temporary URL or fall back to the CLI.

## Lifecycle and limitations

Disconnect awaits the selected listener's close; unresolved close blocks replacement. To return to the CLI, disconnect and clear the SDK path. Health monitoring remains active; approved startup and automatic recovery are intentionally disabled in experimental native mode.

Unit tests cover the adapter contract and cancellation. Live public endpoints, Node/Electron ABI compatibility, crash recovery and the full OS/architecture matrix still need isolated validation before considering a default-provider change. Use the managed CLI for normal operation.

Upstream: [ngrok JavaScript SDK](https://github.com/ngrok/ngrok-javascript) and [getting started](https://ngrok.com/docs/getting-started/javascript). See the [connection guide](CONNECTION_GUIDE.md) for other providers.
