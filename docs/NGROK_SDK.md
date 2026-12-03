# Optional native ngrok SDK investigation

## Decision

Keep the existing verified managed CLI as the default. The official JavaScript SDK is an independently licensed alternative (MIT/Apache-2.0). It embeds ngrok ingress using a native Node module and can create and close listeners without managing a separate CLI subprocess. The official sources are https://github.com/ngrok/ngrok-javascript and https://ngrok.com/docs/getting-started/javascript.

## Proposed experimental provider

- Introduce a distinct opt-in provider behind the existing Tunnel contract. Load only a verified, pinned platform binary on demand; never download code from a project-controlled URL.
- Preserve SecretStorage, explicit remote-access confirmation, stable-domain validation, endpoint verification and OAuth resource binding. Never fall back silently to a different public domain.
- Validate the SDK's N-API/Electron compatibility and supported Windows x64/ARM64, macOS Intel/Apple Silicon, Linux glibc/musl x64/ARM64 targets. Compare package size and startup time against the universal CLI VSIX.
- Exercise actual connect, cancellation, repeated start/stop, process/extension-host crash, domain conflict, reconnect, revoked credentials and cleanup in isolated CI. Prove listener closure before declaring disconnect successful.
- Review SDK dependency licenses, native artifact provenance and checksums. Do not modify vendor loaders or copy proprietary code.

## Experimental backend (opt-in)

The universal VSIX now contains a native SDK adapter, not the native dependency itself. The verified CLI stays the default. Install the official supported package in a trusted directory outside any authorized workspace, for example `npm install --prefix <trusted-directory> --ignore-scripts --save-exact @ngrok/ngrok@1.8.1`. Set the machine-level `devbridge.ngrokSdkPath` to the absolute directory `<trusted-directory>/node_modules/@ngrok/ngrok`. It is a trusted executable-code location, equivalent to choosing an external CLI; never point it at an agent-writable or untrusted package. The adapter checks package identity/version and rejects a package inside the current opened roots. The operator is responsible for the package provenance, integrity and all dependencies.

Configure ngrok with a saved SecretStorage authtoken and a stable HTTPS hostname. Native mode starts manually only, uses the exact selected hostname, never automatically takes over a conflicting tunnel and never falls back to the CLI or a temporary URL. Endpoint and MCP probes still run before activation. Disconnect awaits the specific listener close; an unresolved close blocks replacement. Set the SDK path to an empty string to return to the CLI after disconnect. Normal health monitoring still reports failures. Automatic recovery and approved startup are intentionally disabled for the experimental backend.

Unit tests cover the adapter contract and cancellation. Live public endpoint, Electron compatibility, crash recovery and the full platform matrix still require isolated native SDK validation before it can become the default.
