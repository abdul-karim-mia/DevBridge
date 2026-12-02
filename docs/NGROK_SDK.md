# Optional native ngrok SDK investigation

## Decision

Keep the existing verified managed CLI as the default. The official JavaScript SDK is an independently licensed alternative (MIT/Apache-2.0). It embeds ngrok ingress using a native Node module and can create and close listeners without managing a separate CLI subprocess. The official sources are https://github.com/ngrok/ngrok-javascript and https://ngrok.com/docs/getting-started/javascript.

## Proposed experimental provider

- Introduce a distinct opt-in provider behind the existing Tunnel contract. Load only a verified, pinned platform binary on demand; never download code from a project-controlled URL.
- Preserve SecretStorage, explicit remote-access confirmation, stable-domain validation, endpoint verification and OAuth resource binding. Never fall back silently to a different public domain.
- Validate the SDK's N-API/Electron compatibility and supported Windows x64/ARM64, macOS Intel/Apple Silicon, Linux glibc/musl x64/ARM64 targets. Compare package size and startup time against the universal CLI VSIX.
- Exercise actual connect, cancellation, repeated start/stop, process/extension-host crash, domain conflict, reconnect, revoked credentials and cleanup in isolated CI. Prove listener closure before declaring disconnect successful.
- Review SDK dependency licenses, native artifact provenance and checksums. Do not modify vendor loaders or copy proprietary code.

No SDK dependency was added in this implementation. Research establishes feasibility, not equivalent reliability. A separate experimental provider requires isolated live credentials, platform verification and a release decision.
