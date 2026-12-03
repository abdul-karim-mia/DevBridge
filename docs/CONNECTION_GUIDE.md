# Connection guide

Use localhost for clients on the same machine. For remote clients, choose ngrok, Cloudflare Quick Tunnel or a configured Cloudflare Named Tunnel. DevBridge does not operate a centralized gateway. Stable endpoints are preferable for OAuth and reconnects; temporary tunnel URLs can change.

Use the Connect agent workflow to select the client, authentication method, authorized folders and credential lifetime. Follow the generated client-specific instructions. Client support for remote MCP and authentication varies. Never publish a private MCP URL or token. Remote access consent is bound to the configured exposure and workspace roots; forgetting consent does not revoke agent credentials.

See [README connection setup](../README.md#2-choose-a-connection) and [security](../SECURITY.md).