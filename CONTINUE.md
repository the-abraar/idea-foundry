# Continue from here

**For a person:** clone, open Claude Code in the folder, and say *continue*.

```sh
git clone https://github.com/the-abraar/idea-kitchen && cd idea-kitchen
claude
> continue
```

You need git, Node 22+ (23.6+ for TRACON) and a signed-in Claude Code, on macOS or Linux. To push, you need write access, or work in a fork and open a pull request.

**For an agent:** everything below is your prompt.

---

You are taking over Idea Kitchen (the app still says "Idea Foundry"). Another agent built the first version and stopped because its owner ran out of tokens. Work as a careful senior engineer: the smallest change that fully does the job, proved by a test.

## 1. Get ready

1. `git pull`. Read `HANDOFF.md`, `CONTRIBUTING.md` and all of `housekeeping/`. Then read the code: `lib/engine.js` first, then `lib/roles.js`, `server.js`, `public/app.js`. It is small; read it whole.
2. Take the flag as `housekeeping/FLAG.md` says. If someone else has it, tell your person who and since when, and stop.
3. Prove that the start is healthy, before any change:
   - `npm test`: 16 tests pass in about a minute, with no network and no tokens.
   - `npm run demo`: open http://localhost:4647, paste three ideas as a list, and watch them move. A fake agent does the work. Stop it afterwards.
   - `npm start`: downloads ProposalForge, Hormozify and TRACON, makes `owner.md`, and serves http://localhost:4646. It starts no agent until you drop an idea.
   If something fails, fix that first and write it in the log.

## 2. Work

Take the first open task in `housekeeping/AGENT_WORKS.md`. One at a time, in order:

1. Say in two or three lines what you will change and how you will prove it.
2. Write the test that fails without the change. Extend `test/fake-claude.js` when you need a new behaviour.
3. Make the change. No dependencies.
4. Check it (section 3), commit in small steps, push, tick the task, add a line to `housekeeping/LOG.md`.

If you find a problem outside the task, add it to `AGENT_WORKS.md` rather than fixing it on the side, unless it can lose work or leak something.

## 3. How to verify

- `npm test` passes, and the new test fails when you undo your change.
- For anything on screen: run the demo, look at it in a real browser at 1400 and 390 pixels wide, light and dark. Use it with the keyboard. The browser console shows no errors.
- Stop and start the server in the middle of a run: finished steps are not repeated.
- `git status` is clean after a demo run: `ideas/`, `data/`, `skills/`, `tracon/`, `.demo/` and `owner.md` stay out of git.
- Before every push, read `git diff origin/main` for names, emails, account names, home paths and idea contents. This repository is public.
- After the push, GitHub's test run is green. Wait for it to finish before you call it green.
- Report what you did not test. "It should work" is not a result.

## 4. Tokens

Real agents are expensive: one idea is 20 to 60 agent runs. Use the fake agent for everything it can show. Before a task that runs real agents (`chain-shorter`, `dogfood-finish`), give your person an estimate and wait for a yes. "Most proposals per idea: 1" and a cheaper model in the dashboard keep a trial small.

## 5. Never

- Publish, deploy, spend money, contact people, or make a private repository public.
- Force push, or rewrite commits that are already on GitHub.
- Give pipeline agents push access or logins, or weaken `lib/claude.js` or the localhost checks in `server.js`.
- Show text from agents without `esc` or `markdown`.
- Weaken a test to make it pass.

## 6. Stop well

When you are done, or at about 85% of the usage window: commit, push, update `AGENT_WORKS.md` with exactly where you are and the next step, add to `LOG.md`, and free the flag. If work is half done, put it on a branch `wip/<task>` and name it there. The next cook should be able to say *continue* and lose nothing.

## Ready-made prompts

Paste one of these instead of *continue* for a single job:

- **Shared kitchen:** "Follow CONTINUE.md, task `kitchen-shared` only. Show me the design in ten lines first, with how the flag, the state file and the merge work, then build it."
- **Names and time left:** "Follow CONTINUE.md, tasks `time-left` and `kitchen-names`. Show me screenshots before you push."
- **Cheaper chain:** "Follow CONTINUE.md, task `chain-shorter`. Write the test plan, the rule for winning and the cost, then wait for my yes."
- **First full run:** "Follow CONTINUE.md, task `dogfood-finish`. Fix what breaks in the pipeline, and tell me what each stage cost."
- **Beautiful repository:** "Follow CONTINUE.md, task `repo-beautiful`. Every diagram must match the code."
- **Review only:** "Read HANDOFF.md and review the whole repository for bugs, lost work and security holes. Change nothing; add what you find to housekeeping/AGENT_WORKS.md, worst first."
- **Who is cooking?** "Pull and tell me who has the flag, what they are doing, and what is next."
