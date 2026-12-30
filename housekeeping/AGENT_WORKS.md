# Agent works

Do them in this order. Each is finished when every "Done when" line is true and `npm test` passes. Tick it here and add a line to LOG.md.

- [x] **`kitchen-shared`: a shared workspace for an idea.** An optional extension, like TRACON: without it, nothing changes.
  - Each shared idea gets its own **private** GitHub repository and a page in the dashboard: its proposals and stages, the flag, the four housekeeping files, and its people.
  - The page can create the repository and invite people by GitHub username (use the `gh` command line). It says plainly what they will see before it does so.
  - Move the pipeline's progress (`data/state/<idea>.json`) into the idea's own repository, for example `.kitchen/state.json`, committed after every step. Leave out session ids, account names and home paths. Read the old place once, so existing ideas keep working.
  - Someone else can clone the idea, open it in their own kitchen, and continue with their own Claude account from the last finished step.
  - The flag lives in the idea's private repository. This is decided. Take it before the first agent and free it when the work is pushed; renew it while working; treat it as free after 2 hours of silence. If someone else has it, start no agent and say who and since when.
  - Pull before a step and push after it. If both sides changed, start one agent that reads both versions, keeps the best of each, and must leave the idea's `app/check.sh` passing. Keep both originals on branches. Never force push.
  - Agents still cannot push: the server does it, after the agent has ended.
  - `forge/brief.md` contains the owner's `owner.md`. For a shared idea, leave that part out or ask first. It would also stay in the history, so decide it at intake.
  - Done when: a test with one bare repository and two kitchens on one computer shows (a) kitchen B continues A's idea without repeating a finished step, (b) of two simultaneous attempts to take the flag exactly one wins, (c) an old flag can be taken over, (d) diverged work is merged and both originals still exist, (e) with the extension off, all old tests pass unchanged.
- [x] **`time-left`: time left in the usage window.** Beside "5-hour usage: 76%" show "3.5 of 5 hours left", and the same in days for the 7-day window. `S.usage[window].resetsAt` in `public/app.js` has the time. Done when: it is right just before and just after a reset, and at phone width.
- [x] **`kitchen-names`: Idea Foundry becomes Idea Kitchen everywhere.** App, README, CONTRIBUTING, package name, and the README of the-abraar/proposal-forge. Playful status lines, with the real stage name always beside them:

  | Stage | Lines, picked per agent so they do not flicker |
  |---|---|
  | ProposalForge | Chopping veggies, peeling onions, sharpening knives |
  | Evidence | Tasting the broth, checking the pantry |
  | Business case | Pricing the menu, counting the till |
  | Product manager | Writing the recipe |
  | Build | Baking, frying things, steaming momos, kneading dough |
  | QA and UX | Taste test |
  | Fixes | Glazing, one more pinch of salt |
  | Decision | Plating up |

  Done when: no "Foundry" is left in what a user sees, screen readers hear the real stage, and the README screenshot is new (from `npm run demo`).
- [ ] **`chain-shorter`: compare the short research chain with the long one.** The short chain is built (setting *Research*). Not done: the comparison with real agents. Plan, rule for winning and cost are in [docs/chain-test.md](../docs/chain-test.md). Costs tokens: ask your person first. Done when: the result table is filled in and a person has chosen the default.
- [x] **`pm`: a PM you can talk to, and a Housekeeping page.** Decisions, status and log, questions, conversation, additions to the idea; the PM chooses rounds, models, effort and extra agents.
- [ ] **`pm-for-real`: try the PM with a real Claude.** First one turn on a small model: does the CLI accept `--tools`, `--effort` and the answer's schema together? Then one idea on the short research. Check that it does not record trivia as decisions, asks seldom, and answers honestly. Costs tokens: ask first. Done when: what it did well and badly is in HANDOFF.md, and the prompt is mended.
- [ ] **`share-for-real`: try sharing on real GitHub.** With a throwaway idea: create, invite a second account, join, resume on both, press Stop, get the newest version. Costs a few agent runs, or none with `CLAUDE_BIN` set to the fake agent. It makes a real private repository: ask first.
- [x] **`no-false-gtm`: no "go to market" while QA fails.** When the last test round did not pass, the decision agent can only answer "needs work" or "do not go on".
- [ ] **`dogfood-finish`: finish the first real run.** Steps are under "The dogfood run" in HANDOFF.md. It is also the first real test of build, QA, UX and decision. If the business step says "not viable", that is a valid end: record it. Costs tokens too: ask first.
- [x] **`repo-beautiful`: a repository people want to join.** A `PHILOSOPHY.md` linked near the top of the README: why it exists, the whole flow as striking diagrams (Mermaid or SVG kept in the repository, readable in light and dark mode), the kitchen names and why each fits, and the principles (no agent judges its own work, evidence before opinion, "no" is a good result, everything is a commit). Do it after `kitchen-names` and `chain-shorter`, so it shows the final flow. Done when: someone new can explain the flow after two minutes on the page, and every claim matches the code.
