OpenAI GPT and Codex:
- Keep the XML tags (GPT-5 models read them well), and state the task and its hard constraints near the top of `<context>` as well as in `<execution>`: these models follow the start and end of long prompts most reliably.
- Remove contradictions: every rule must hold alongside every other one. Where two rules could clash, say which wins.
- Give search an early-stop rule: one parallel batch of searches, read the top hits, stop once the target files are known.
- Set a size budget for the final report that scales with the change (a few lines for a small fix).
- Require the executor to reconcile its plan before finishing: each planned item done, or named as not done with the reason.
