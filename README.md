# StreamlineCY Dev Dashboard

[![CI](https://github.com/Kaxtos/dev-dashboard/actions/workflows/ci.yml/badge.svg)](https://github.com/Kaxtos/dev-dashboard/actions/workflows/ci.yml)
![Node.js 24 or newer](https://img.shields.io/badge/node-%E2%89%A524-339933)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

One page for all your coding projects. Start and stop them with a click, open them in your
browser, and put an AI coding assistant (Claude Code, Codex or Grok Build) to work on any of them, all
from a dashboard that runs on your own computer.

![Setting up the dashboard, adding five projects, launching one and browsing the agents](docs/demo.gif)

## What it does, in 30 seconds

- **Every project gets a card.** Launch it, stop it, open it in the browser, open it in VS Code.
- **Chat next to a live preview.** Ask for a change, see it appear in the page beside the chat.
- **Your assistant is one click away.** Each card opens Claude Code, Codex or Grok in that project, in a terminal inside the page.
- **Ready-made agents.** Install a code reviewer, a blog writer, a bug detective and more, then give them tasks.
- **It uses the subscription you already have.** You sign in to Claude, ChatGPT or Grok yourself. No API key is needed.
- **Free, and it runs on your computer.** The dashboard has no account and no server of its own, and it keeps your project list and settings on your machine. Your assistant works as it always does: Claude Code, Codex or Grok sends your requests and the code it reads to its own company. Optional extras (API keys, the Telegram remote) contact their own services when you switch them on.

## Build view: chat next to your site

Press **Build** on any project to open a split screen: a chat with your assistant on the left,
the running project on the right. Ask for a change in your own words, watch the assistant make
it, and see the page update. You can switch the preview between desktop, tablet and phone sizes.

![A chat with Claude Code beside a live preview of the site it is editing](docs/build.jpg)

## Quick start

You need [Node.js](https://nodejs.org) 24 or newer, and a Claude, ChatGPT or Grok subscription.
On Linux you also need Python, `make` and a C++ compiler (on Debian or Ubuntu:
`sudo apt install build-essential python3`), because the built-in terminal is compiled during
the first start.

```
git clone https://github.com/Kaxtos/dev-dashboard.git
cd dev-dashboard
npm start
```

On Windows you can double-click `launch.bat` instead.

The first start installs what it needs and takes a minute or two. Your browser then opens the
dashboard at http://localhost:4011. Keep the window you started it from open while you use it.

## First run

A short setup guide walks you through three steps:

1. **Connect an assistant.** It checks for Claude Code, Codex and Grok Build, offers to install them, and opens their own sign-in. The dashboard never sees your password.
2. **Two choices.** Which assistant to use by default, and where new projects should be created.
3. **Add your projects.** It lists the project folders it finds and works out how to start each one. Tick the ones you want.

![Adding projects that already exist](docs/add-existing.jpg)

Adding a project never changes anything inside its folder. Saving keys in a project's **Keys (.env)** tab changes only the lines you edited in its `.env` file; comments and everything else are left as they were. You can add more later with
**Add Existing**, from any folder, and remove a project from the dashboard without touching its files.

## Settings

Everything is on one page, behind the **Settings** button: assistants, the projects folder,
optional API keys (each with a Test button), what agents are allowed to do, and the extras.

![The Settings page](docs/settings.jpg)

- **What agents are allowed to do.** By default an agent can create and edit files inside the project folder and nothing else. "Full access" lets Claude Code and Grok agents also run commands without asking. Leave it off unless you trust the project and the task.
- **Network.** Two switches, both off at first. One lets other devices on your network open the projects you launch (for testing on a phone). The other lets you use the dashboard itself from your other devices, for example through Tailscale.
- **Extras.** Three bigger features are off until you switch them on: Daily reports (an AI manager reviews all your projects twice a day), Social queue (draft and schedule social posts) and Telegram remote (control the dashboard from your phone). The Telegram bot obeys nobody until you send it the code shown in Settings, so only you can link it.
- **API keys are optional.** A free Google or Groq key lets lighter agents run without using your assistant's allowance. A few agents (social posts, ads, email campaigns, images) need a key.

## Agents

![The Agents tab](docs/agents.jpg)

An agent is a specialist with its own instructions. Press **Install**, then either type its
name in an assistant session or give it a task from a project page.

| | Claude Code | Codex | Grok Build |
| --- | --- | --- | --- |
| Project instructions file | `CLAUDE.md` | `AGENTS.md` | `AGENTS.md` |
| How you call an agent | `/agent-name` | `$agent-name` | `/agent-name` |
| Where agents are installed | `~/.claude/skills/` | `~/.codex/skills/` | `~/.grok/skills/` |
| Agent strength | each agent has its own Claude model | each agent's size sets Codex's effort (low, medium, high) | Grok chooses its own model |

Installing an agent adds it for every assistant found on the computer. If you already have
your own skill with the same name, the dashboard asks before replacing or deleting it. The Features & Issues
board fills in automatically only from Claude Code sessions.

## Windows, macOS and Linux

The dashboard was built and is used daily on Windows. The automated tests, which start the
server and launch and stop a project, also pass on macOS and Linux on every change. It has not
yet had day-to-day use on those systems, so if something misbehaves there, please open an issue.

## Where things are kept

| What | Where |
| --- | --- |
| Your project list, reports, agent notes | `data/` in this folder (git-ignored) |
| Settings and API keys | `~/.dev-dashboard/config.json` |
| Installed agents | `~/.claude/skills/`, `~/.codex/skills/` and `~/.grok/skills/` |

## If something goes wrong

| What you see | What to do |
| --- | --- |
| "Port ... is being used by another program" | Close that program, or change the ports in Settings → Advanced (or set `DASHBOARD_PORT` and `DASHBOARD_API_PORT`). |
| "The dashboard server is not answering" | The window you started it from was closed. Run `npm start` again. |
| An assistant shows "Sign-in expired" | Settings → "Install, sign in or test an assistant" → Sign in again. |
| A project has "no start command yet" | Open the project, go to its Settings tab, and type the command that starts it. |

## For developers

`npm run dev` runs the server and the page with live reload. `npm run build` builds the page.
`npm test` runs the tests. They start the real server in a sandbox with its own temporary home
folder, so they never touch your own dashboard, settings or installed agents. The same tests
run on Windows, macOS and Linux for every push and pull request.

| Variable | Default | Purpose |
| --- | --- | --- |
| `DASHBOARD_PORT` | `4011` | Port for the web page |
| `DASHBOARD_API_PORT` | `5330` | Port for the local server |
| `DASHBOARD_PROJECTS_DIR` | `~/Projects` | Folder new projects are created in |
| `DASHBOARD_DATA_DIR` | `./data` | Folder for the dashboard's own data |
| `DASHBOARD_CONFIG_DIR` | `~/.dev-dashboard` | Folder for the settings file |

## Security

The dashboard can run commands and edit `.env` files on your computer, and it has no login.
It listens on `127.0.0.1` only and refuses requests from other websites. The projects it
launches are also kept to your own computer. Both can be opened up to your local network in
Settings → Network; leave those switches off on public or shared Wi-Fi.

**Warning:** with "Use the dashboard from my other devices" switched on, anyone who can reach
the dashboard's port can run commands on your computer, with no password. Use it only on a
private network you control, such as Tailscale. Never forward the dashboard's ports on your
router or expose them to the internet.

Found a security problem? See [SECURITY.md](SECURITY.md) for how to report it privately.

## Licence

MIT. Copyright (c) 2026 StreamlineCY.
