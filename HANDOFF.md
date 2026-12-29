# Handoff, 30 December 2026

Where things stand and what we learned. What to do is in [CONTINUE.md](CONTINUE.md) and [housekeeping/AGENT_WORKS.md](housekeeping/AGENT_WORKS.md).

## What it is

You paste rough ideas. Each becomes its own git repository, and a chain of AI agents argues it out, checks the money, writes the product documents, builds it, tests it, and gives a go-to-market decision. A local web page shows it all. README.md has the stages, CONTRIBUTING.md the files. There are no dependencies: Node, git and Claude Code.

## What works, and how we know

| Part | State |
|---|---|
| Whole pipeline: queue, parallel mode, retries, resume, usage limits, stop, sleep, lost internet | Covered by `npm test` with a fake agent |
| ProposalForge stage and evidence step | Ran with real agents |
| Verifier, business case, product manager, build, QA, UX, decision | **Never finished with real agents** |
| TRACON page: sessions, DAG, tokens | Used with a real TRACON on macOS |
| Handover text given to a replacement agent | Tested with a fake TRACON only |
| Choosing another Claude account | Sign-in check tried for real; no agent has run on a second account |
| Closing the lid | Simulated in a test, not tried on a real laptop |
| Linux | GitHub runs the tests. Nobody has used it there |
| Windows | Does not work: stopping agents uses Unix process groups |

## Decisions already made

- Ideas run one after another by default; parallel is a choice.
- The number of proposals is a maximum. One strong proposal, or none, is a fine result.
- Skills are never copied here. They are downloaded from their own repositories on every start.
- The flag for shared work lives in each idea's private GitHub repository, not on a website.
- TRACON is only read from, never changed. It refuses to be shown inside another page on purpose; do not work around that.
- The name becomes Idea Kitchen.

## What the first run taught us

- **One good prompt beat the long chain** on the one idea we tried: 23.5 key facts with a working source on average, against 12, at about a sixth of the cost. It was judged by AI agents and its verifier did not finish, so treat it as a strong hint, not proof.
- An agent before the build cost about $1.20 to $1.90 at API prices and took 3 to 6 minutes, on Opus 5.6. The evidence step took 24 minutes.
- That agent also started seven Claude runs of its own, about $14 that the dashboard could not see. A rule in `lib/roles.js` now forbids it. It is only a rule, not a lock.
- A deny rule for `git push` did not stop a push, because a user's own hook can rewrite commands. That is why `lib/claude.js` blocks pushing through the environment.
- The agents are not in a sandbox. A reviewer got a browser working in Anthropic's sandbox runtime, with limits; a signed-in agent in there is untested.
- The last agent can answer "go to market" even after three failed QA rounds. Nothing in the code stops it yet.

## The dogfood run

The first real idea is this app itself. Its files and progress are in the **private** repository `the-abraar/idea-kitchen-dogfood`; ask the owner for access. It stopped in the verifier (`p1.verify-1`). To go on with it, from this folder, with the server stopped:

```sh
ID=idea-foundry-i-paste-rough-ideas-and-get
git clone https://github.com/the-abraar/idea-kitchen-dogfood ideas/$ID
mkdir -p data/state && cp ideas/$ID/.kitchen/state.json data/state/$ID.json
npm start        # open the idea, then press "Resume from the last finished step"
```

`IDEA.md` and `forge/brief.md` there mention a path on the first computer. Where they say the code is in that folder, use this repository.
