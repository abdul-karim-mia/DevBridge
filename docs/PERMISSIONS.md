# Permissions

Access separates Permissions and Workspaces. Select defaults, all agents or one agent, and the applicable workspace scope. Workspace permission drafts require Save; device policies apply immediately after any required local confirmation. Bulk edits do not add workspace grants.

Safe blocks workspace changes; Auto reviews eligible mutations; Developer allows ordinary development operations; Turbo is an explicit per-agent overlay within authorized scopes. Use the preset dropdown and individual Shell policy dropdown. Global shell Deny and mandatory reviews remain hard boundaries. Tool rules inherit to new operations; changing a tool rule resets its operation overrides. Compound operations honor dependency restrictions.

Device tools are disabled by default and require separate local authorization. Engine Deny is a hard block. Safe revokes device grants; Auto and Developer reset existing enabled device policies to Ask. Turbo preserves explicit device policies and resolves authorized Inherit to Allow. It never grants an unapproved device. Device operation Deny hides the operation from discovery.

See [security](../SECURITY.md) and [automation internals](automation-integration.md).