// Single source for everything the page says. Components render this; nothing else defines it.

export const ENDPOINT = 'https://prompt-improver.oweninnes.com/mcp';
export const REPO = { href: 'https://github.com/owenob1/prompt-improver', label: 'github.com/owenob1/prompt-improver' };

export const META = {
  title: 'prompt-improver MCP',
  description: 'A remote MCP server that turns rough coding requests into checked XML specs.'
};

export const HERO = {
  title: 'prompt-improver',
  lead: 'Turn a rough coding request into a precise, checkable spec before your agent writes a line.',
  detail: 'Vague asks get vague work. prompt-improver rewrites the request as a spec with scope, done criteria, verification steps and the questions worth asking first, then checks it. Your agent does the work against that spec.',
  meta: ['Remote MCP server', 'Agent Skill for coding CLIs', 'Free, sign-in optional']
};

export const SETUP = {
  claudeCode: `claude mcp add --transport http prompt-improver ${ENDPOINT}`,
  // Five lines: the nesting stays readable and the panel stays close to the others in height
  // (the tab area reserves the tallest one).
  json: `{
  "mcpServers": {
    "prompt-improver": { "type": "http", "url": "${ENDPOINT}" }
  }
}`,
  chatSteps: [
    'In Claude, ChatGPT or Grok, open the connector settings and add a custom (remote) MCP server.',
    'Paste the endpoint URL.',
    'Leave authentication off, or choose OAuth to sign in with your passkey and use your saved defaults.'
  ]
};

export const TRY_EXAMPLES = [
  'add form validation to the signup page',
  'the dashboard is slow, fix it',
  'add dark mode and remember the choice'
];

// One real transformation, shortened: the full one is the first example in the skill's examples/before-after.md.
export const BEFORE_AFTER = {
  before: 'add form validation to the signup page',
  after: `<done>
  Empty, invalid and short fields show inline errors.
  npm test and npx tsc --noEmit exit 0.
</done>

<task id="1" name="signup-validation">
  <requirements>
    - Email: required, valid format, max 255 characters
    - Password: min 8 characters, a number and a letter
    - Validate on blur; show every error on submit
    - One Zod schema shared by client and server
  </requirements>
  <verification>
    - Run npm test -- --testPathPattern=signup
    - Submit empty: all three errors appear
  </verification>
</task>

<escape>
  If the form cannot show inline errors, say so once
  and continue. Do not switch to toasts.
</escape>`
};

export const FEATURES = [
  { title: 'Checked, not just rewritten', body: 'Every spec is validated: a task, verification per task, a final check that re-reads the changed files. Weak specs go back for a fix.' },
  { title: 'Asks before guessing', body: 'Gaps are listed as confirmed, default or ask. Two or more open questions and your agent asks you first.' },
  { title: 'Works with your agent', body: 'Claude Code, Claude, Cursor, Codex, Gemini and any MCP client. The server calls no model: your agent writes the spec.' },
  { title: 'Your defaults, your rules', body: 'Sign in with a passkey to save a default mode, target model and a playbook of project rules applied to every spec.' },
  { title: 'Tokens like any API', body: 'Create named API tokens for CI and headless clients, see usage per day, revoke any time. OAuth sign-in for clients that support it.' },
  { title: 'Also a local skill', body: 'The same rules ship as an Agent Skill that runs your own CLI headlessly, with cost per run, presets and test-protection hooks.' }
];

export const STEPS = [
  { title: 'improve_prompt', body: 'Send the request as written. You get the rules a spec must follow, and a handle.' },
  { title: 'Write the spec', body: 'Your agent writes the XML spec from those rules, without starting the work.' },
  { title: 'validate_prompt', body: 'The server checks it and says what next: fix it, show it to you, or carry it out.' }
];

export const SURFACES = [
  { name: 'improve_prompt', kind: 'Tool', text: 'Returns the generation instructions and a handle for the request.' },
  { name: 'validate_prompt', kind: 'Tool', text: 'Checks a spec and returns the next step.' },
  { name: 'improve', kind: 'Prompt', text: 'A slash command that starts the loop.' },
  { name: 'skill://prompt-improver/SKILL.md', kind: 'Skill', text: 'The same workflow and its references, for clients that load skills over MCP.' }
];

// Request and response shapes: the JSON-RPC messages as they go over the wire, taken from the live
// server's output (long values shortened with …). JSONC, so an elided run can say what it stands for.
const HANDLE = 'eyJ2IjoxLCJtb2RlIjoicGxhbiIs…';
const json = (value: unknown) => JSON.stringify(value, null, 2);
const call = (id: number, name: string, args: object) =>
  json({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
const MORE = '"__more__"';

export const API = [
  {
    name: 'improve_prompt',
    summary:
      'Send the request exactly as the user wrote it. Leave mode out and the server asks the user, or defaults to plan when the client cannot ask.',
    request: call(1, 'improve_prompt', {
      request: 'Add a dark mode toggle to the settings page',
      mode: 'plan',
      context: 'Optional. Facts from package.json, CLAUDE.md, recent git log.',
      target_model: 'Optional. The model that will carry out the spec, for example opus or gpt-6-sol.',
      capabilities: { codebase_nav: ['rg'], docs: ['mcp:context7'] }
    }),
    responseNote: 'Text only: a short header, then the generation instructions (about 80 KB), then links to the references.',
    response: json({
      jsonrpc: '2.0',
      id: 1,
      result: {
        content: [
          {
            type: 'text',
            text: `handle: ${HANDLE}\nmode: plan\nnext_step: Write the XML spec by following these instructions, then call validate_prompt …`
          },
          { type: 'text', text: '<the generation instructions: rules, template, worked examples, your request as data>' },
          {
            type: 'resource_link',
            uri: 'skill://prompt-improver/references/xml-template.md',
            name: 'references/xml-template.md',
            mimeType: 'text/markdown'
          },
          '__more__'
        ]
      }
    }).replace(MORE, '// … 4 more resource_link items, one per reference file')
  },
  {
    name: 'validate_prompt',
    summary:
      'Send the spec your agent wrote, without code fences, and the handle from the previous call. Every call returns a new handle; after three failed attempts the server says to stop.',
    request: call(2, 'validate_prompt', { xml: '<context>…</context> … <check>…</check>', handle: HANDLE }),
    responseNote: 'Structured JSON, with the validator report as text alongside.',
    response: json({
      jsonrpc: '2.0',
      id: 2,
      result: {
        content: [{ type: 'text', text: 'VALIDATION: FAIL (1 error(s), 1 warning(s))\n…' }],
        structuredContent: {
          passed: false,
          errors: ['no check block found'],
          warnings: ['no escape clause found — name a contradiction once and continue'],
          attempt: 1,
          mode: 'plan',
          open_questions: [],
          handle: HANDLE,
          next_step: 'Fix exactly the errors above, change nothing else, and call validate_prompt again with the new handle.'
        }
      }
    })
  }
];

export const NEXT_STEPS = [
  { when: 'Errors', then: 'Fix only the listed errors and validate again with the new handle.' },
  { when: 'Third failure', then: 'Stop and show the spec and its errors to the user.' },
  { when: 'Open questions', then: 'Two or more ask items in execute mode: the user is asked first (a form, or in chat), at most twice.' },
  { when: 'Passed, plan', then: 'Show the spec to the user, open questions first, and stop.' },
  { when: 'Passed, execute', then: 'Carry out the spec, then run its check block.' }
];
