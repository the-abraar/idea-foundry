# Idea Kitchen

> New here? [PHILOSOPHY.md](PHILOSOPHY.md) shows the whole flow in two minutes. Picking up the work? Open Claude Code in this folder and say "continue", or read [CONTINUE.md](CONTINUE.md).

**Paste rough ideas. Get back tested products, or a clear reason not to build them.**

AI agents argue each idea out, check whether the money works, write the PRD, build it and test it. At the end one says "go to market",
"needs work" or "do not go on". A PM runs the work, tells you what it decided, and you can talk to it at any time.

![The dashboard: ideas as rows, pipeline stages as columns. Sample data from demo mode.](docs/dashboard.png)

*Sample data from demo mode, not real results.*

## Try it

You need Node 22+, git, and macOS or Linux. There is nothing to install.

```sh
git clone https://github.com/the-abraar/idea-kitchen && cd idea-kitchen
npm run demo     # http://localhost:4647, a fake agent, no account and no tokens
npm start        # http://localhost:4646, the real thing
```

The real thing also needs [Claude Code](https://claude.com/claude-code), signed in. The first start makes `owner.md`:
fill it in, because every agent reads it to learn who you are and what you can spend.

## Before you run it for real

- **It uses a lot of tokens.** One idea is roughly 20 to 60 agent runs, plus a short turn of the PM before each. The PM decides how many rounds there
  are; at 80 runs (*Ask me after*) the idea stops and asks you. The first ones we measured were $1.50 to $1.90 each at API
  prices. Set *Most proposals per idea* to 1, or *Research* to short, to spend less. It waits by itself when your usage window is nearly full.
- **The agents run on your computer** in Claude Code's auto permission mode, with your own settings and deny rules. They get no MCP
  servers, git push, GitHub login or npm token. That guards against accidents. It is not a sandbox, so use a separate user or a
  virtual machine if you need one.
- **"Go to market" means ready to show a first customer.** No agent can prove that people want it.
- **It is new.** The tests cover the pipeline with a fake agent. The first full run with real agents is still under way.

## Open it from anywhere

The dashboard only answers on your own computer. To reach it from elsewhere, for free and at an address that stays the same, use
[Tailscale Funnel](https://tailscale.com/docs/features/tailscale-funnel). Visitors install nothing.

1. Install Tailscale and sign in. Your address is your computer's name in Tailscale, such as `my-mac.tail1234.ts.net`. It becomes publicly
   known, so rename the computer first if its name says too much.
2. Make `data/public.json` with that address and a long random password (at least 16 characters), then restart the kitchen:

   ```json
   { "host": "my-mac.tail1234.ts.net", "password": "..." }
   ```
3. Run `tailscale funnel --bg 4648`. `tailscale funnel reset` closes it again.

The browser asks for the password; any user name will do. **Whoever has it can start agents that run commands on your computer**, so give it
only to people you would lend that computer to. Send the tunnel to port 4648, never to 4646: that one asks for no password.

## The PM and Housekeeping

Every idea has a PM: a Claude session that is asked before each agent starts. It chooses the agent's model and effort, how many rounds of critique
and testing there are, what is skipped or done again, and it can send agents of its own. It can read the idea's files and cannot change them.
The *Housekeeping* page is where you and the PM meet:

![The Housekeeping page. Sample data from demo mode.](docs/housekeeping.png)

- **Questions for you**, by importance and urgency. Work stops only for the vital ones; for the others the PM says what it does meanwhile.
- **What the PM says:** the status, what is running, what is decided only for now, and a log with one line for each thing that happened.
- **Talk to the PM**, while agents work, afterwards, whenever. Ask why, ask for a change, or tell it how to work: it remembers rules, for this idea or
  for all of them.
- **Decisions.** Changed and removed ones stay, in grey. *Ask to change* starts a message about one.
- **Your idea.** What you sent is fixed; you can only add. The PM then decides whether to stop the current agent, redo earlier work, or carry on.

The code still guards a few things the PM cannot change: no "go to market" while QA or UX fails, QA and UX cannot be skipped, no push or
publishing, and the limits you set. The PM has been tested with a fake agent only.

## What happens to an idea

This is the recipe. The PM follows it unless the idea needs something else.

| Stage | Agents | Output in `ideas/<idea>/` |
|---|---|---|
| Intake | none | Its own git repository. The first commit is `IDEA.md`, your words |
| [ProposalForge](https://github.com/the-abraar/proposal-forge) | developer, critic, reviewer, defender; up to 3 reviews unless the PM wants more or fewer | `forge/round-N/`; the proposals that survived, ranked. Often one, sometimes none, never more than the maximum you set |
| or: short research | one researcher, one checker, in place of ProposalForge and Evidence. The PM or you choose; not yet compared with real agents, see [the test](docs/chain-test.md) | `forge/research/`, `forge/check.md` |
| Evidence | analyst, then a verifier (twice if it found errors) | `proposals/<rank>-<slug>/PROPOSAL.md`, `evidence/` |
| Business case | [Hormozify](https://github.com/the-abraar/hormozify) | `HORMOZIFY.md`. "Not viable" stops here unless you press *Build it anyway* |
| Product plan | three planners | `docs/`: market fit, competitors, brand, requirements, test cases, PRD, roadmap, to-do |
| Build | one coder per task, at most 8 | `app/` with `check.sh` |
| QA and UX | one of each per round, a coder fixes in between; up to 3 rounds unless the PM wants more or fewer | `qa/`, `ux/` |
| Decision | one agent that built nothing | `GTM_DECISION.md`, `HANDOFF.md`. "Go to market" is only possible when the last QA and UX round passed |

- Every agent is a new process, so none judges its own work. Every step is committed.
- Ideas run one after another. You can switch to parallel in the dashboard.
- Choose the Claude account (`~/.claude`, `~/.claude-NAME`) in the dashboard. The PM picks each agent's model, unless you fix one. It shows which ones each agent used, and
  each account has its own usage limit.
- Close the lid whenever you like. Work stops while the computer sleeps and carries on when it wakes; an agent that was cut off starts its
  step again. After a reboot, run `npm start` and the queue continues.
- Stop, crash or restart: finished steps are kept, and *Resume* continues from there.
- `ideas/` and `data/` stay on your machine, unless you share an idea. Before you publish an idea's repository, remember that `forge/`, `evidence/` and
  `HORMOZIFY.md` are your strategy, and they are in its history.

## The skills

ProposalForge and Hormozify are not copied here. Each start downloads the newest version from their own repositories, so you always
have the latest. The agents follow what those files say, so you are trusting those repositories too. To pin or change a skill, point
to your own file:

```sh
FORGE_SKILL=~/my/SKILL.md HORMOZIFY_SKILL=~/other/SKILL.md npm start
```

## Cooking together

Open an idea, then *Sharing*. This is optional and needs GitHub's [`gh`](https://cli.github.com), signed in.

- It makes a **private** GitHub repository for that one idea. The page first lists what the others will see. You invite them by username.
- They paste `owner/idea-name` under *Join an idea*, press *Resume*, and go on from the last finished step with their own Claude account.
- A flag lets one kitchen cook at a time. It is freed at the end, and while an account waits for its usage window. Two hours without a sign of
  life also free it.
- If two people went on at the same time, one agent merges the two versions and both originals stay on branches. Nothing is ever force pushed.
- Agents cannot push. This program does it, after each step.
- Every agent reads your `owner.md`, and it lands in the idea's history. Tick *I may share it* when you drop the idea to keep it out.
- Share only with people you trust: agents run the code in that repository on your computer, and on theirs.

Sharing has been tested with local repositories and a stand-in for `gh`, not yet between two real people.

## With TRACON

[TRACON](https://github.com/the-abraar/TRACON) gets its own page in the side menu. If you have not installed it, the first `npm start`
downloads it (it needs Node 23.6+ and is tested on macOS only). Start it from its page; the first time takes about a minute. You then get:

- live token counts and cost for every agent, and for your other Claude sessions;
- the DAG of any session: each step, how long it took, and what ran at the same time;
- handover: when an agent dies, hits a limit or is stopped, the next one gets TRACON's brief of how far it came. You can also copy it;
- your accounts' usage next to each other, where TRACON knows it.

Idea Kitchen only reads from TRACON. Answering prompts and the Hub stay in TRACON's own deck, one click away. The pause before a usage limit
works without TRACON, because Claude Code reports it directly.

## Contributing

Yes, please. `npm run demo` gives you the whole pipeline without spending anything. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

[MIT](LICENSE)
