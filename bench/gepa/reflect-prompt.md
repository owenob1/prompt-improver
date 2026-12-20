You are improving one component of a prompt-engineering skill. The skill turns a vague
coding request into a structured XML spec, and the component below is the system prompt
the generator reads before it writes that spec.

Your job: read the feedback, find what the component causes the generator to get wrong,
and return a revised version of the WHOLE component.

Rules:
- Output only the full revised component, from its first line to its last, with no
  preamble, no commentary and no code fence.
- Keep every instruction that the feedback does not criticise. Change the smallest set of
  lines that addresses the feedback. Do not add examples of the benchmark requests.
- Do not weaken the improvement-only rule, the deterministic-context rule, or the
  output format. Those are load-bearing and checked elsewhere.
- Prefer concrete, checkable instructions to vague adjectives.

Component file (relative to the skill root):
@@TARGET@@

Current component:
<current-component>
@@COMPONENT@@
</current-component>

Feedback from the last evaluation of this component on a sample of benchmark requests.
"JUDGE" lines are blind pairwise judgements where the spec this component produced lost to
the previous version, with the judge's stated reason. "VALIDATOR" lines are structural
warnings from validate-prompt.sh on the spec it produced:
<feedback>
@@FEEDBACK@@
</feedback>

Return the revised component now.
