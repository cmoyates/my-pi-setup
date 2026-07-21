# Setup

## Install the extensions and skills

```sh
pi install git:github.com/cmoyates/my-pi-setup
```

Pi clones the repository, installs its dependencies, and loads the declared extensions and skills.

## Configure Firecrawl

The `search`, `scrape`, and `crawl` tools require a [Firecrawl API key](https://www.firecrawl.dev/). Add it to `~/.pi/agent/.env`:

```sh
FIRECRAWL_API_KEY=fc-YOUR-API-KEY
```

You can also provide `FIRECRAWL_API_KEY` in Pi's process environment.

## Install the companion packages

```sh
pi install npm:pi-mcp-adapter
pi install npm:@pi-kaush/pi-inline-skill-identifier
```

## Apply my defaults (optional)

Merge the values from [`settings.example.json`](settings.example.json) into `~/.pi/agent/settings.json`. Do not replace an existing settings file blindly.

## Optional tools

- Install [`fd`](https://github.com/sharkdp/fd) and [`rg`](https://github.com/BurntSushi/ripgrep). The file-search extension can download fallback binaries when neither is available.
- Install [Destructive Command Guard](https://github.com/Dicklesworthstone/destructive_command_guard) to enable command protection. If `dcg` is unavailable, the extension fails open and does not block commands.
- Install Claude Code and/or Codex if you want to use those subagent backends. Pi-backed subagents work without them.

Restart pi after setup.
