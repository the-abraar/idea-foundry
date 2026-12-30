# Contributing

You do not need a Claude account to work on most of this.

```sh
npm run demo     # the dashboard and the whole pipeline with a fake agent, http://localhost:4647
npm test         # under a minute, no network, no tokens
```

The demo keeps its data in `.demo/`; delete that folder to start fresh. Words in an idea steer the fake agent: `HOPELESS` (no proposal
survives), `CRASH` (an agent dies), `SLOW`, `LIMIT` (a usage limit), `BUGGY` (QA never passes). To make the fake PM do something, write it a message such as `PM{"next":{"go":"replan"}}`, or put a line `AT p1.build-1 {...}`
in the idea. They are in `test/fake-claude.js`. Sharing in
the demo uses a stand-in for GitHub inside `.demo/`, so nothing leaves your computer.

## Where things are

| File | What it does |
|---|---|
| `lib/roles.js` | What each agent is told, which files it must write, and the shape of its answer |
| `lib/engine.js` | The recipe (the usual order of the steps), retries, resume, usage limits, the queue |
| `lib/manager.js` | The PM: what it is told, what it may answer, and its notebook, which is all the memory it has |
| `lib/changes.js` | What the PM may change in the plan, and when that is refused |
| `lib/desk.js` | When the PM is asked, how its orders are carried out, and what you send to it |
| `lib/claude.js` | Starts one agent, and takes push and publish access away from it |
| `lib/skills.js` | Downloads the skills |
| `lib/tracon.js` | Reads from TRACON, if it is there |
| `lib/progress.js` | The progress that travels with an idea, `.kitchen/state.json`: what goes in, checking it, merging two |
| `lib/share.js` | Everything that talks to GitHub: the private repository, the flag, push and fetch |
| `lib/housekeeping.js` | The notes for people in a shared idea |
| `lib/git.js` | Commits |
| `server.js` | The local API. Only answers to localhost, and with a password to the address in `data/public.json` on a port of its own |
| `public/` | The dashboard: plain HTML, CSS and JavaScript, no build step |

## Good first contributions

- **Share a real run.** What did it decide, what did it cost, and where was it wrong? This helps most.
- **Improve a prompt** in `lib/roles.js`. Say in the pull request what the agent did before and after on a real idea.
- **Support another agent CLI** (Codex, Gemini and others). `runClaude` in `lib/claude.js` is the only place that knows about Claude.
- **Run the agents in a container.** They run directly on the machine today.
- **Windows.** Stopping an agent uses Unix process groups.

To change how proposals are argued or how the money is judged, go to
[ProposalForge](https://github.com/the-abraar/proposal-forge) or [Hormozify](https://github.com/the-abraar/hormozify). They reach
everyone here on the next start.

## Rules

- No dependencies. Node and the browser have been enough so far; open an issue first if you think they are not.
- New logic comes with a test that fails without it.
- No agent judges its own work, and nothing the pipeline shows is invented. A change must keep both true.
- Agents quote web pages, so everything shown in the dashboard goes through `esc` or `markdown`.
- Never commit `owner.md`, `ideas/` or `data/`. Git ignores them; keep it that way.

## Security problems

This program starts agents on people's computers. Please report a hole privately, through **Security → Report a vulnerability** on GitHub.
