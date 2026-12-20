# PreToolUse hook pack

Run-time checks for `Edit`, `Write` and `MultiEdit`. Both hooks exit 2 to block (the reason on stderr goes to the model) and exit 0 to allow.

## protect-tests.sh

Blocks a change to a test file when it:

- removes a line containing an assertion (`assert`, `expect(`, `should`, `t.Error`, `t.Fatal`, `XCTAssert`, ...), or
- leaves fewer assertion lines than before (a `Write` to an existing file, or an edit that drops a duplicate), or
- adds a skip or ignore (`.skip(`, `xit(`, `xdescribe(`, `it.only(`, `@pytest.mark.skip`, `@unittest.skip`, `t.Skip(`, `#[ignore]`, `@Disabled`, `test.todo`).

Test files are paths whose basename matches `*_test.*`, `*.test.*`, `*.spec.*` or `test_*.py`, or whose project-relative path contains `tests/`, `test/`, `__tests__/` or `spec/`. Everything else is allowed.

Opt-outs: set `PROMPT_IMPROVER_ALLOW_TEST_EDITS=1`, or create an empty `.prompt-improver/allow-test-edits` in the project. Without `jq` the hook allows the edit and prints one notice line. A parse failure also allows the edit.

## protect-paths.sh

Blocks edits to paths listed in `.prompt-improver/protected-paths` in the project root, one glob per line. Blank lines and lines starting with `#` are ignored. Globs use shell `case` patterns against the project-relative path, so `config/*.yml` matches `config/prod.yml`, and a trailing slash (`secrets/`) protects everything under that directory. Without the file, or without `jq`, the hook allows the edit.

## Wiring

When installed as the `prompt-improver` plugin, `plugins/prompt-improver/hooks/hooks.json` registers both hooks for `Edit|Write|MultiEdit`.

To install outside the plugin, copy or symlink `skills/prompt-improver/hooks/` and add to `.claude/settings.json` (or `~/.claude/settings.json`), with the path adjusted to where the scripts live:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Edit|Write|MultiEdit",
        "hooks": [
          { "type": "command", "command": "/abs/path/to/skills/prompt-improver/hooks/protect-tests.sh" },
          { "type": "command", "command": "/abs/path/to/skills/prompt-improver/hooks/protect-paths.sh" }
        ]
      }
    ]
  }
}
```

Requirements: bash, and `jq` for the hooks to enforce anything.
