# Connection and authentication

DevBridge runs a local gateway. The operator chooses its exposure; DevBridge does not run a centralized relay. Remote web clients normally require a reachable HTTPS MCP endpoint.

## Providers

| Provider | Setup and intended use |
| --- | --- |
| Localhost | Same-host clients; no public tunnel |
| ngrok | Configure an [authtoken](https://dashboard.ngrok.com/get-started/your-authtoken) and stable [HTTPS hostname](https://dashboard.ngrok.com/domains); managed CLI is the default |
| Cloudflare Quick Tunnel | Temporary remote endpoint; URL may change after restart |
| Cloudflare Named Tunnel | Configure cloudflared, the tunnel name/ID and public HTTPS origin using the [Cloudflare guide](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/create-local-tunnel/) |

For named tunnels, enter the HTTPS origin without appending /mcp. Provider account requirements and service limits are independent of DevBridge. An optional experimental [native ngrok adapter](NGROK_SDK.md) is not the default.

Remote consent is bound to the configured exposure and resolved folder scope. Remembering connection approval is optional and does not authorize new agents. Forgetting remote approval does not revoke credentials. Automatic startup and reconnect are restricted to previously approved configurations; temporary remote URLs and unsupported recovery configurations require manual setup.

## Connect an agent

Use Connect agent to select the client, authentication mode, lifetime and explicit workspace grants. Follow the generated setup instructions instead of pasting a generic JSON configuration into a web connector.

| Method | Notes |
| --- | --- |
| OAuth | Clean HTTPS MCP URL; published client identity where supported, dynamic registration (DCR), or own client registration with exact redirect URI |
| Static bearer | MCP URL plus complete Authorization header, or raw token if requested by the client |
| Private URL | Secret-bearing URL for compatible clients without a separate authorization field; treat the entire URL as a credential |
| HTTP JSON / legacy SSE | Configuration exports for compatible clients; legacy SSE is optional and limited to supported transports |

ChatGPT, Claude and Gemini web client capabilities vary by account and version. Use the client-specific options DevBridge actually offers. For current setup examples, see the [README](../README.md#4-connect-your-ai-client). Token JSON exporters also support compatible desktop/CLI clients. Never commit exported configuration containing secrets.

OAuth pairing requires local review: compare the browser code with the DevBridge dialog, verify the client and requested grants, and approve only an initiated pairing. Registration alone does not grant access. Pairing expires after 15 minutes. Access tokens expire within an hour and refresh while the grant remains valid. Completed OAuth grants are stored in workspace-scoped SecretStorage and restore on the same verified HTTPS endpoint. Changing the endpoint invalidates prior OAuth grants. Static credentials use their own saved expiration and revocation state; the default session lifetime is eight hours. Explicit until-revoked grants are available.

## Transport and recovery

Modern MCP uses Streamable HTTP at the generated MCP URL. Automatic response transport uses SSE where supported and JSON for Cloudflare Quick Tunnel. JSON or SSE can be selected explicitly where compatible. Optional legacy SSE is a distinct transport and does not expose the modern device tools.

Home displays verified endpoint health. Restart or reconnect using the current provider configuration; do not reuse an obsolete temporary URL. Stable endpoints are preferable for OAuth. Automatic recovery is opt-in and bounded. A stale or conflicting tunnel may require local confirmation or intervention in the provider dashboard.

If a client fails to connect, check gateway health, exact endpoint, credential validity, selected authentication mode and the client's MCP support. Reauthorize if the OAuth endpoint changed. See [permissions](PERMISSIONS.md) and [security](../SECURITY.md).
