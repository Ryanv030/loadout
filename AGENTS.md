# Helping someone install Loadout

Use the installation sequence in [README.md](README.md). Do not run setup from a temporary clone. The installed launcher depends on the permanent checkout.

1. Check macOS, Node 24, npm, Git and the Apple Command Line Tools. Look for an existing checkout, app, launcher and catalog by path only. Stop and explain any conflicts before changing them. Never overwrite a checkout, replace an unrelated launcher or weaken Gatekeeper.
2. Review the scripts, install locked dependencies, run tests, build and smoke-test. Report failures without printing secrets. Opening the app leaves client settings alone.
3. Have the owner choose **Create my catalog** and select a folder. For a new clock-only catalog, run `~/.local/bin/mcp-catalog check` and `~/.local/bin/mcp-catalog probe loadout-clock`. For an existing catalog, ask before any probe or credential access.
4. Ask for the intended client. Use an explicit pair such as `plan --only=codex,loadout-clock`. Confirm that the plan names only the intended client, files and server. Summarize additions, replacements and removals. Wait for explicit approval before the matching apply. Never apply all servers as a shortcut. If the plan changes, stop and review it again.
5. Have the owner start a fresh session in the chosen folder and call the clock. Distinguish an installed app, a successful probe and a verified client tool call.

Do not upload client files, copy secret values, read Keychain values, approve browser logins or run `keys refresh` on the owner's behalf. Never import from untrusted projects. Keep tests on temporary homes and synthetic catalogs.
