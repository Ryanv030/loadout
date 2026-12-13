# Loadout

[**Open the interactive preview**](https://ryanv030.github.io/loadout/)

See which MCP servers run locally, which connect to a provider, and which entries point to the same service. Try the sample in your browser. No install or account required.

## Try it in a minute

1. Open **Linear** and switch between its two connections.
2. Go back and choose **Local**. Compare the Google Analytics package with the local notes script.
3. Select **Inspect a JSON file** to explore your own setup. **Close file** returns to the sample.

The viewer accepts plain JSON up to 2 MB with an `mcpServers` or `servers` object. Each entry needs a short server name and a command or HTTP(S) URL. Unsupported entries are skipped.

## What stays local

The viewer reads the selected file in the tab. It shows names, recognized providers, package names and whether headers or environment variables are present. It never uploads your configuration, runs commands, tests logins or writes changes. A recognized name or address does not verify the installed software.

For offline use, [download the HTML file](https://raw.githubusercontent.com/Ryanv030/loadout/main/index.html) using **Save As**, then open it in a browser. The page includes the fonts, icons, example data and third-party notices.

## Feedback

[Open an issue](https://github.com/Ryanv030/loadout/issues) with what you tried and what surprised you. Please use made-up examples. Never post configuration files, credentials or screenshots of private settings.

This repository distributes the read-only browser preview. The desktop app and its management features are separate.
