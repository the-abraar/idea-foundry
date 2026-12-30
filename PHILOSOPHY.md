# Why there is a kitchen

Ideas are cheap, and building has become cheap too. What is still expensive is spending weeks on something nobody wanted. An AI that is asked "is this good?" says yes, and one that is asked to build will build anything.

So this is a kitchen with several cooks, and most of them are there to send dishes back. You bring a rough idea. You get a tested product, or a written reason to leave it. Both save you time.

## Who runs the kitchen

Each idea has a PM. It is asked before every agent, and it may change anything about the plan below: more rounds or fewer, a step left out or done again, another model, an extra agent. The flow is the recipe, and the PM is the chef.

```mermaid
flowchart LR
    O([You]) -- "add, ask, answer" --> M{PM}
    M -- "decisions, status, questions" --> O
    M -- "who is next, which model, what to look for" --> A[Agent]
    A -- "result, and the choices it made" --> M
    M -. "stop, change of plan" .-> A
    A --> R[(The idea's repository)]
    M -. reads .-> R

    classDef ask fill:#1b64be,stroke:#1b64be,color:#fff
    class M ask
```

The PM never writes the product, so it has nothing of its own to defend. It stops the work for you only when going on without your answer would waste most of it.

## The whole flow

```mermaid
flowchart TD
    I([Your words, the first commit]) --> C{Which research?}
    C -- long --> F[ProposalForge<br/>develop, attack, judge, defend<br/>up to 3 reviews]
    C -- short --> R[One researcher<br/>one checker]
    F --> K{Anything left?}
    R --> K
    K -- no --> X1([No proposal survived])
    K -- "yes, long" --> E[Evidence<br/>then a verifier]
    K -- "yes, short" --> B
    E --> B{Business case<br/>do the numbers work?}
    B -- no --> X2([Not viable])
    X2 -. you say: build it anyway .-> P
    B -- yes, or if --> P[Planners<br/>market, requirements, plan]
    P --> D[Build<br/>one coder per task, at most 8]
    D --> Q{QA and UX<br/>is it good?}
    Q -- "no, up to 3 rounds" --> G[A coder fixes]
    G --> Q
    Q -- "yes, or rounds used up" --> V{Decision}
    V --> Y([Go to market<br/>only if QA and UX passed])
    V --> W([Needs work])
    V --> Z([Do not go on])
    W -. you ask for another round .-> G

    classDef stop fill:#b3261e,stroke:#b3261e,color:#fff
    classDef go fill:#0b6b1f,stroke:#0b6b1f,color:#fff
    classDef ask fill:#1b64be,stroke:#1b64be,color:#fff
    class X1,X2,Z stop
    class Y go
    class C,K,B,Q,V ask
```

An idea can stop in three places. Two of them come before a line of code is written, because that is where stopping is cheap.

## Nobody tastes only their own soup

Each box is a new process that starts with an empty memory. It knows what the files say, not what the last agent hoped.

```mermaid
flowchart LR
    subgraph makes [Makes it]
      A1[Developer] ~~~ A2[Analyst] ~~~ A3[Researcher] ~~~ A4[Coder]
    end
    subgraph checks [Judges it]
      B1[Critic, then reviewer] ~~~ B2[Verifier] ~~~ B3[Checker] ~~~ B4[QA, then UX]
    end
    A1 --> B1
    A2 --> B2
    A3 --> B3
    A4 --> B4
```

## Two cooks, one stove

A shared idea has its own private repository. A flag on a separate branch says who is cooking. Git accepts only one of two pushes made from the same commit, so there is always exactly one winner, without a server in the middle.

```mermaid
sequenceDiagram
    participant A as Ada's kitchen
    participant G as Private repository
    participant B as Bo's kitchen
    A->>G: take the flag
    B->>G: take the flag
    G-->>B: refused, Ada is cooking
    loop every step
        A->>G: send the finished step
    end
    Note over A: usage window is full
    A->>G: free the flag
    B->>G: take the flag, get the work
    Note over B: goes on at the next step,<br/>with Bo's own account
```

If both went on anyway, for example offline, one agent makes the best of the two versions. Both originals stay on branches.

## The names

| In the kitchen | What it is | Why it fits |
|---|---|---|
| Chopping veggies, peeling onions | ProposalForge, or the researcher and checker | Most of the work is taking things off. It can make you cry |
| Tasting the broth | Evidence | You cannot argue about salt. You taste it |
| Pricing the menu | Business case | A dish that loses money on every plate is not saved by more guests |
| Writing the recipe | Product plan | Someone else must be able to cook from it |
| Baking, steaming momos | Build | Heat. You can no longer take the eggs out |
| Taste test | QA and UX | By someone who did not cook it |
| One more pinch of salt | Fixes | Small, and then taste again |
| Plating up | Decision | It leaves the kitchen, or it does not |
| The flag | One kitchen at a time | Two cooks on one stove burn things |

The dashboard always shows the real stage beside the kitchen line.

## What we hold to

1. **No agent judges its own work.** Whoever checks is a new process.
2. **Evidence before opinion.** A claim about the world carries the address of the page it came from, or the word "unverified".
3. **"No" is a good result.** No agent is asked to fill a list. One proposal is fine, and so is none.
4. **Everything is a commit.** Your words, every argument, every fix. You can read how it got here, and a crash loses at most one step.
5. **The code decides what code can decide.** While QA or UX fails, the last agent is not even offered "go to market", and the PM cannot skip the tests.
   Your words are never edited: they are the first commit, and you can only add.
6. **Agents cook, people serve.** Agents do not publish, buy, or write to anyone. What only you can do ends up in a list for you.
7. **Say what is not known.** No agent can prove that people want something. "Go to market" means ready to show a first customer.

Rules 2, 3 and 6 are partly instructions, and an agent can break an instruction. What the code itself enforces is in `lib/engine.js`, `lib/changes.js` and `lib/claude.js`. The agents are not in a sandbox.
