# Loadout

Manage MCP servers across Claude Code, Codex and Antigravity from one Mac app. Group connections by service, see where each server runs, control folder access and renew browser sign-ins. The app and its catalog engine are both here.

**Mac beta · macOS 13 or later · Node.js 24 · Git · Apple Command Line Tools**
Tested on Apple Silicon. Build locally from source. No Loadout account, paid API or 1Password account is needed to try the included clock.

## Ask your coding agent to install it

Paste this into an agent that can run commands on your Mac.

> Install Loadout from https://github.com/Ryanv030/loadout on this Mac. Read README.md and AGENTS.md first. Check prerequisites and existing installations. Clone into ~/.local/share/loadout, review the setup script, run npm ci --ignore-scripts, npm test, npm run setup and npm run smoke, then open ~/Applications/Loadout.app. Help me create my first catalog in the app and verify loadout-clock. Ask which agent I use, show the proposed changes for just that agent and clock, and wait for my approval before applying them. Keep my existing configs and credentials private. Stop on any conflict. Never use sudo or disable macOS protections.

Once Loadout opens, choose **Create my catalog** and pick a project folder. This creates a real local MCP server called **Loadout Clock** for that folder and its subfolders. No client settings change yet. If you already have a trusted catalog, choose **Open my catalog** instead. Opening an existing catalog can check its browser sign-ins.

## Install it yourself

Check that `node --version` shows 24.x and `xcode-select -p` prints a path. Run these commands as your own user.

```sh
git clone https://github.com/Ryanv030/loadout.git "$HOME/.local/share/loadout"
cd "$HOME/.local/share/loadout"
npm ci --ignore-scripts
npm test
npm run setup
npm run smoke
open "$HOME/Applications/Loadout.app"
```

Keep the checkout in place. The app uses `~/.local/bin/mcp-catalog`, which points to the engine in that folder. Setup records the Node executable in `engine/node` so Finder can find it. The build downloads Electron, creates a local ad hoc signature and verifies the app. There is no notarized download yet.

Setup refuses to replace an existing app or unrelated launcher. If the only conflict is a trusted existing catalog, inspect it locally and opt in with `npm run setup -- --existing-catalog`. Keep a backup before making changes.

## Make your first tool call

After creating your catalog, ask your agent to check the clock. This example targets Codex. Substitute `claude-code` or `antigravity` as appropriate.

```sh
mc="$HOME/.local/bin/mcp-catalog"
"$mc" check
"$mc" probe loadout-clock
"$mc" plan --only=codex,loadout-clock
```

The probe should report **1 of 1 answered**. A probe checks connectivity independent of folder rules. Read the plan before connecting. The agent's configuration will point to a local launcher. That launcher checks the working folder when a session starts. The catalog controls availability, not filesystem permissions or process isolation.

Only if the plan matches what you want, run `"$mc" apply --only=codex,loadout-clock`. Start a new Codex session **inside the selected folder** and ask it to call `current_time` on `loadout-clock`. It returns the current UTC time. Use **Loadout Clock → Edit access** to change the folder rule, then start a new session to test the change.

## Bring your own servers

- **Inspect a client file** reads a JSON file locally. It does not import, run or register servers.
- To migrate, review the [catalog guide](CATALOG.md). The engine can draft entries from installed clients. You choose which ones to activate and where. Only run trusted commands.
- **Sources** lists vault access and configured credential references. 1Password is optional. Never put a secret value in a catalog, chat, issue or commit.

[Try a read-only browser demo](https://ryanv030.github.io/loadout/) if you just want to see the interface. It opens with examples and can inspect your JSON locally. The desktop app is what manages servers.

## Development

The desktop shell and native file pickers live in [mac](mac), the grid and management logic in [src](src), and the MCP launcher, bridge and client adapters in [engine](engine). The [browser demo](share) is a separate static build.

| Command | Purpose |
| --- | --- |
| `npm test` | Type-check and run the UI and isolated engine tests, including a real clock call |
| `npm run build` | Build the app and ZIP under `out/loadout` without installing |
| `npm run smoke` | Run the packaged app with a temporary home, simulated picker and disposable catalog |
| `npm run preview` | Generate the standalone browser demo in `out/loadout-share` |

## Uninstall

Before removing the checkout, remove any client pointers to its `engine/bin` launchers. Review the client backups under `~/.mcp-catalog/backups` if needed. Quit Loadout, stop its bridge with `~/.local/bin/mcp-catalog daemon stop` if running, then remove the app, the launcher symlink after confirming its target, and the checkout. Keep `~/.mcp-catalog` and Keychain items unless you explicitly want to delete your data.

[Report a problem](https://github.com/Ryanv030/loadout/issues) using made-up server names and redacted examples.
