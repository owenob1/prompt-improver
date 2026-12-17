Claude (Opus, Sonnet, Haiku, Fable):
- Keep the XML tags; long data and documents first, instructions and the query last.
- Frame rules positively (what to do) and give the reason for each constraint that is not obvious.
- No "be thorough" or "use every tool" lines: current Claude models over-trigger tools on them. Set depth through scope and the stop conditions instead.
- Never rely on a prefilled assistant turn; ask for the output shape in `<check>` or the task instead.
