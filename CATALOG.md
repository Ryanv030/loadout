# Using the catalog

The active file is `~/.mcp-catalog/catalog.json`. **Create my catalog** creates it exclusively and starts with one folder. An agent can do the same with `~/.local/bin/mcp-catalog init "/path/to/an/existing/project"` after you choose the folder. Neither path changes a client's configuration.

## Bring over a server

1. **Inspect a client file** lets you look at a JSON configuration without connecting to any of its servers. The importer is separate. Only use it with trusted client settings and projects.
2. Run `~/.local/bin/mcp-catalog import "/path/to/project"` to draft a migration from supported clients. This can read settings for multiple agents and contact configured remote URLs to check whether they require login. It writes `~/.mcp-catalog/catalog.draft.json`. Keep the draft private. It can contain paths and command arguments. Move any earlier draft aside first.
3. Review the draft locally. Resolve any `FILL-IN` markers, check commands and URLs, and narrow folder rules. Back up your active file before merging the server entries you want into its `servers` object. Do not replace the whole catalog with the draft.
4. Run `~/.local/bin/mcp-catalog check`. If a server needs a browser login, run `~/.local/bin/mcp-catalog login NAME` yourself and check the account. Run `~/.local/bin/mcp-catalog probe NAME` for the trusted server. This starts its configured command or sends a request to its provider.
5. Use `~/.local/bin/mcp-catalog plan --only=codex,NAME` and inspect the targets. Replace `codex` with `claude-code` or `antigravity` for a different client. Check the plan carefully if a server has the same name as a client. Applying a plan can replace same-name entries, including folder overrides. Only after review use `apply` with the same filter. Keep the backups private.
6. Reopen the catalog to see your changes. A folder change takes effect for new sessions without syncing the client again.

## Configuration example

Here is a single server entry to add inside `servers`. Use your actual project path and a unique lowercase server name.

```json
{
  "linear": {
    "remote": { "url": "https://mcp.linear.app/mcp" },
    "login": { "kind": "sign-in" },
    "on": ["~/Projects/example"]
  }
}
```

A local server uses `local` with a `command` and optional `args` array instead of `remote`. A server without credentials uses `"login": { "kind": "none" }`. A folder covers its subfolders. An empty `on` list disables a server. Keep access narrow. A server that runs locally executes with your user permissions. Folder rules control which sessions are offered tools and do not sandbox the server.

## Credentials

The engine supports browser sign-in, header keys and local environment keys. See [the schema and validation rules](engine/src/catalog.ts). Store references in the catalog and keep actual values in your secret store. Agent configuration backups may contain credentials from the original client files.

- A Keychain reference uses `keychain:service/item` or `service/item`.
- A 1Password reference uses `op://VAULT_ID/ITEM_ID/FIELD`. Under **Sources → Add vault**, choose **Find accounts** and select a dedicated vault. This requires the 1Password CLI and desktop integration. Allowing a vault does not assign a field or copy anything.
- For 1Password, the owner must run `~/.local/bin/mcp-catalog keys refresh` in a terminal, review the requested fields, and approve the copy to macOS Keychain. Repeat after rotation. Never give an agent the values or ask it to answer the approval prompt.
