// The account page island. Passkey sign-in, API tokens, connected apps, defaults, passkeys, usage and
// account deletion. Every request is same-origin; status and errors go to one polite live region.
import {
  browserSupportsWebAuthn,
  startAuthentication,
  startRegistration,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON
} from '@simplewebauthn/browser';
import { useEffect, useId, useRef, useState, type ReactNode, type SyntheticEvent } from 'react';
import { CopyButton } from '@/components/CopyButton';
import { Button } from '@/components/ui/button';
import {
  api,
  isCancelled,
  loadMe,
  messageOf,
  when,
  type Connection,
  type CreatedToken,
  type Me,
  type Mode,
  type Passkey,
  type Settings,
  type Token
} from '@/lib/account-api';
import { ENDPOINT } from '@/lib/site';

const FIELD =
  'h-9 w-full min-w-0 rounded-md border bg-background px-inset-x text-body shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30';
const AREA =
  'w-full min-w-0 rounded-md border bg-background px-inset-x py-inset-y text-body shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30';
const CARD = 'flex flex-col gap-stack rounded-xl border bg-card p-gutter shadow-sm sm:p-gutter-wide';
const LABEL = 'text-small font-medium';
const HINT = 'text-small text-muted-foreground';

type View =
  | { kind: 'loading' }
  | { kind: 'disabled' }
  | { kind: 'failed'; message: string }
  | { kind: 'signed-out' }
  | { kind: 'signed-in'; me: Me; connections: Connection[] };

interface Notice {
  tone: 'status' | 'error';
  text: string;
}

// Where to go after a passkey sign-in: back into the OAuth consent screen when the URL asks for it.
function continueAfterSignIn(): boolean {
  const next = new URLSearchParams(location.search).get('next');
  if (next && next.startsWith('/oauth/authorize')) {
    location.assign(next);
    return true;
  }
  return false;
}

function requirePasskeys(): void {
  if (!browserSupportsWebAuthn()) throw new Error('This browser cannot use passkeys.');
}

async function registerPasskey(name: string): Promise<void> {
  requirePasskeys();
  const optionsJSON = await api<PublicKeyCredentialCreationOptionsJSON>('POST', '/auth/register/options', { name });
  const response = await startRegistration({ optionsJSON });
  await api('POST', '/auth/register/verify', { response });
}

export function Account() {
  const [view, setView] = useState<View>({ kind: 'loading' });
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<CreatedToken | null>(null);
  const busyRef = useRef(false);

  async function refresh(): Promise<void> {
    const me = await loadMe();
    if (!me) {
      setRevealed(null);
      setView({ kind: 'signed-out' });
      return;
    }
    // Already signed in and sent here by the OAuth consent screen: go straight back.
    if (continueAfterSignIn()) return;
    const { connections } = await api<{ connections: Connection[] }>('GET', '/auth/connections');
    setView({ kind: 'signed-in', me, connections });
  }

  async function start(): Promise<void> {
    setView({ kind: 'loading' });
    try {
      const { enabled } = await api<{ enabled: boolean }>('GET', '/auth/status');
      if (!enabled) {
        setView({ kind: 'disabled' });
        return;
      }
      await refresh();
    } catch (err) {
      setView({ kind: 'failed', message: messageOf(err) });
    }
  }

  // Runs once, on the client only: the server renders the loading view.
  useEffect(() => {
    void start();
  }, []);

  // Runs one action at a time. A dismissed passkey prompt ends quietly; other errors go to the live region.
  async function run(key: string, task: () => Promise<void>): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(key);
    setNotice(null);
    try {
      await task();
    } catch (err) {
      if (!isCancelled(err)) setNotice({ tone: 'error', text: messageOf(err) });
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }

  const say = (text: string) => setNotice({ tone: 'status', text });

  const createAccount = (name: string) =>
    run('create', async () => {
      await registerPasskey(name);
      if (continueAfterSignIn()) return;
      say('Account created. You are signed in.');
      await refresh();
    });

  const signIn = () =>
    run('signin', async () => {
      requirePasskeys();
      const optionsJSON = await api<PublicKeyCredentialRequestOptionsJSON>('POST', '/auth/login/options', {});
      const response = await startAuthentication({ optionsJSON });
      await api('POST', '/auth/login/verify', { response });
      if (continueAfterSignIn()) return;
      say('Signed in.');
      await refresh();
    });

  const signOut = () =>
    run('signout', async () => {
      await api('POST', '/auth/logout', {});
      say('Signed out.');
      await refresh();
    });

  const createToken = (name: string) =>
    run('token', async () => {
      const created = await api<CreatedToken>('POST', '/auth/tokens', { name });
      setRevealed(created);
      await refresh();
    });

  const revokeToken = (id: string) =>
    run(`revoke:${id}`, async () => {
      await api('DELETE', `/auth/tokens/${encodeURIComponent(id)}`);
      say('Token revoked.');
      await refresh();
    });

  const revokeConnection = (id: string) =>
    run(`disconnect:${id}`, async () => {
      await api('DELETE', `/auth/connections/${encodeURIComponent(id)}`);
      say('App disconnected.');
      await refresh();
    });

  const addPasskey = (name: string) =>
    run('passkey', async () => {
      await registerPasskey(name);
      say('Passkey added.');
      await refresh();
    });

  const removePasskey = (id: string) =>
    run(`passkey:${id}`, async () => {
      await api('DELETE', `/auth/passkeys/${encodeURIComponent(id)}`);
      say('Passkey removed.');
      await refresh();
    });

  const saveSettings = (settings: Settings) =>
    run('settings', async () => {
      await api<{ settings: Settings }>('PUT', '/auth/settings', settings);
      say('Defaults saved.');
      await refresh();
    });

  const deleteAccount = () =>
    run('delete', async () => {
      await api('DELETE', '/auth/account');
      setRevealed(null);
      say('Your account was deleted.');
      await refresh();
    });

  const live = (
    <div role="status" aria-live="polite" className="text-small">
      {notice && <p className={notice.tone === 'error' ? 'text-destructive' : undefined}>{notice.text}</p>}
    </div>
  );

  if (view.kind === 'disabled') {
    return (
      <div className="flex flex-col gap-stack">
        <h1 className="text-display font-semibold tracking-tight">Accounts are not enabled on this server</h1>
      </div>
    );
  }

  if (view.kind === 'loading') {
    return (
      <div className="flex flex-col gap-section">
        <Header />
        {live}
      </div>
    );
  }

  if (view.kind === 'failed') {
    return (
      <div className="flex flex-col gap-section">
        <Header>
          <p className="max-w-prose text-muted-foreground">Your account could not be loaded. {view.message}</p>
          <div>
            <Button variant="outline" onClick={() => void start()}>
              Try again
            </Button>
          </div>
        </Header>
        {live}
      </div>
    );
  }

  if (view.kind === 'signed-out') {
    return (
      <div className="flex flex-col gap-section">
        <Header lead="Create API tokens for prompt-improver, then connect your apps with them.">
          <p className="max-w-prose text-muted-foreground">
            Passkeys sign you in with Touch ID, Face ID, Windows Hello or a security key. There is no password.
          </p>
        </Header>
        {live}
        <CreateAccount busy={busy} onCreate={createAccount} />
        <div className={CARD}>
          <h2 className="text-title font-semibold tracking-tight">Already have an account?</h2>
          <div>
            <Button variant="outline" onClick={() => void signIn()} disabled={busy !== null}>
              Sign in with a passkey
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const { me, connections } = view;
  return (
    <div className="flex flex-col gap-section">
      <Header lead={`Signed in as ${me.user.name}.`} />
      {live}

      <Section id="tokens" title="API tokens">
        <p className={HINT}>
          A token lets an MCP client, such as Claude Code, call prompt-improver as you. Each token is shown once, when it
          is created.
        </p>
        {revealed && <TokenReveal token={revealed} onDone={() => setRevealed(null)} />}
        <TokenList tokens={me.tokens} busy={busy} onRevoke={revokeToken} />
        <TokenForm busy={busy} onCreate={createToken} />
      </Section>

      <Section id="apps" title="Connected apps">
        <p className={HINT}>Apps you connected through OAuth, such as Claude.ai or ChatGPT.</p>
        <ConnectionList connections={connections} busy={busy} onDisconnect={revokeConnection} />
      </Section>

      <Section id="defaults" title="Defaults">
        <DefaultsForm settings={me.settings} busy={busy} onSave={saveSettings} />
      </Section>

      <Section id="passkeys" title="Passkeys">
        <PasskeyList passkeys={me.passkeys} busy={busy} onRemove={removePasskey} />
        <PasskeyForm busy={busy} onAdd={addPasskey} />
      </Section>

      <Section id="usage" title="Usage">
        <dl className="grid gap-stack sm:grid-cols-2">
          <div className="flex flex-col gap-stack-tight rounded-lg border p-inset-x">
            <dt className={HINT}>Requests today</dt>
            <dd className="text-title font-semibold">{me.usage.today}</dd>
          </div>
          <div className="flex flex-col gap-stack-tight rounded-lg border p-inset-x">
            <dt className={HINT}>Requests, last 30 days</dt>
            <dd className="text-title font-semibold">{me.usage.last_30_days}</dd>
          </div>
        </dl>
      </Section>

      <Section id="account" title="Account">
        <div>
          <Button variant="outline" onClick={() => void signOut()} disabled={busy !== null}>
            Sign out
          </Button>
        </div>
        <DeleteAccount name={me.user.name} busy={busy} onDelete={deleteAccount} />
      </Section>
    </div>
  );
}

function Header({ lead, children }: { lead?: string; children?: ReactNode }) {
  return (
    <header className="flex flex-col gap-stack">
      <h1 className="text-display font-semibold tracking-tight">Account</h1>
      {lead && <p className="max-w-prose text-title">{lead}</p>}
      {children}
    </header>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-stack">
      <h2 id={id} className="text-title font-semibold tracking-tight">
        {title}
      </h2>
      {children}
    </section>
  );
}

// A destructive action that asks inline first. No window.confirm.
function ConfirmAction({
  label,
  question,
  confirmLabel,
  disabled = false,
  onConfirm
}: {
  label: ReactNode;
  question: string;
  confirmLabel: string;
  disabled?: boolean;
  onConfirm: () => void | Promise<void>;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <Button variant="outline" size="sm" disabled={disabled} onClick={() => setAsking(true)} className="shrink-0">
        {label}
      </Button>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-stack-tight">
      <span className="text-small">{question}</span>
      <Button variant="destructive" size="sm" onClick={() => void onConfirm()}>
        {confirmLabel}
      </Button>
      <Button variant="ghost" size="sm" onClick={() => setAsking(false)}>
        Cancel
      </Button>
    </div>
  );
}

function TokenList({ tokens, busy, onRevoke }: { tokens: Token[]; busy: string | null; onRevoke: (id: string) => void }) {
  if (tokens.length === 0) return <p className={HINT}>No tokens yet.</p>;
  return (
    <ul className="divide-y rounded-lg border">
      {tokens.map((t) => (
        <li
          key={t.id}
          className="flex flex-col gap-stack-tight p-inset-x sm:flex-row sm:items-center sm:justify-between sm:gap-stack"
        >
          <div className="flex min-w-0 flex-col">
            <span className="font-medium wrap-anywhere">{t.name}</span>
            <span className="font-mono text-code text-muted-foreground">{t.prefix}…</span>
            <span className={HINT}>
              Created {when(t.created_at)} ·{' '}
              {t.last_used_at === null ? 'Not used yet' : `Last used ${when(t.last_used_at)}`}
            </span>
          </div>
          <ConfirmAction
            label={
              <>
                Revoke<span className="sr-only"> {t.name}</span>
              </>
            }
            question="Revoke this token? Clients using it will stop working."
            confirmLabel="Revoke token"
            disabled={busy !== null}
            onConfirm={() => onRevoke(t.id)}
          />
        </li>
      ))}
    </ul>
  );
}

function TokenForm({ busy, onCreate }: { busy: string | null; onCreate: (name: string) => void }) {
  const id = useId();
  const [name, setName] = useState('');
  function submit(e: SyntheticEvent<HTMLFormElement>) {
    e.preventDefault();
    const clean = name.trim();
    if (!clean) return;
    onCreate(clean);
    setName('');
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-stack-tight sm:flex-row sm:items-end">
      <div className="flex min-w-0 flex-1 flex-col gap-stack-tight">
        <label htmlFor={id} className={LABEL}>
          Token name
        </label>
        <input
          id={id}
          className={FIELD}
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          pattern=".*\S.*"
          maxLength={64}
          placeholder="For example: work laptop"
          autoComplete="off"
        />
      </div>
      <Button type="submit" disabled={busy !== null}>
        {busy === 'token' ? 'Creating…' : 'Create token'}
      </Button>
    </form>
  );
}

function TokenReveal({ token, onDone }: { token: CreatedToken; onDone: () => void }) {
  const claudeCommand = `claude mcp add --transport http prompt-improver ${ENDPOINT} --header "Authorization: Bearer ${token.token}"`;
  const jsonConfig = JSON.stringify(
    { mcpServers: { 'prompt-improver': { url: ENDPOINT, headers: { Authorization: `Bearer ${token.token}` } } } },
    null,
    2
  );
  return (
    <section
      aria-labelledby="new-token-title"
      className="flex flex-col gap-stack rounded-xl border border-ring bg-accent p-gutter sm:p-gutter-wide"
    >
      <h3 id="new-token-title" className="font-semibold">
        Token “{token.name}” created
      </h3>
      <p className="font-medium">Copy it now. This token will not be shown again.</p>
      <div className="flex items-center gap-stack-tight rounded-md border bg-card py-inset-tight pr-inset-tight pl-inset-x">
        <code className="min-w-0 flex-1 wrap-anywhere font-mono text-code leading-bar">{token.token}</code>
        <CopyButton value={token.token} label="Copy token" />
      </div>
      <p className={HINT}>Set up a client with it:</p>
      <Snippet title="Claude Code" code={claudeCommand} />
      <Snippet title="JSON config" code={jsonConfig} />
      <div>
        <Button variant="outline" size="sm" onClick={onDone}>
          I have copied the token
        </Button>
      </div>
    </section>
  );
}

function Snippet({ title, code }: { title: string; code: string }) {
  return (
    <figure className="flex min-w-0 flex-col overflow-hidden rounded-md border bg-card">
      <figcaption className="flex items-center gap-inline border-b bg-muted py-inset-tight pr-inset-tight pl-inset-x">
        <span className="text-small leading-bar font-medium">{title}</span>
        <span className="ml-auto flex">
          <CopyButton value={code} />
        </span>
      </figcaption>
      <pre className="code-body overflow-x-auto whitespace-pre">
        <code>{code}</code>
      </pre>
    </figure>
  );
}

function ConnectionList({
  connections,
  busy,
  onDisconnect
}: {
  connections: Connection[];
  busy: string | null;
  onDisconnect: (id: string) => void;
}) {
  if (connections.length === 0) return <p className={HINT}>No apps are connected.</p>;
  return (
    <ul className="divide-y rounded-lg border">
      {connections.map((c) => (
        <li
          key={c.id}
          className="flex flex-col gap-stack-tight p-inset-x sm:flex-row sm:items-center sm:justify-between sm:gap-stack"
        >
          <div className="flex min-w-0 flex-col gap-inset-tight">
            <span className="font-medium wrap-anywhere">{c.client_name}</span>
            <span className={HINT}>Connected {when(c.created_at)}</span>
            {c.scope.length > 0 && (
              <div className="flex flex-wrap gap-inset-tight">
                {c.scope.map((s) => (
                  <span key={s} className="rounded-md border bg-muted px-inset-tight font-mono text-code">
                    {s}
                  </span>
                ))}
              </div>
            )}
          </div>
          <ConfirmAction
            label={
              <>
                Disconnect<span className="sr-only"> {c.client_name}</span>
              </>
            }
            question={`Disconnect ${c.client_name}? It will need to connect again.`}
            confirmLabel="Disconnect"
            disabled={busy !== null}
            onConfirm={() => onDisconnect(c.id)}
          />
        </li>
      ))}
    </ul>
  );
}

const MAX_PLAYBOOK = 6000;

function DefaultsForm({
  settings,
  busy,
  onSave
}: {
  settings: Settings;
  busy: string | null;
  onSave: (settings: Settings) => void;
}) {
  const modeId = useId();
  const modelId = useId();
  const playbookId = useId();
  const hintId = useId();
  const [mode, setMode] = useState<Mode | ''>(settings.default_mode ?? '');
  const [model, setModel] = useState(settings.target_model ?? '');
  const [playbook, setPlaybook] = useState(settings.playbook ?? '');

  function submit(e: SyntheticEvent<HTMLFormElement>) {
    e.preventDefault();
    onSave({
      default_mode: mode === '' ? null : mode,
      target_model: model.trim() || null,
      playbook: playbook.trim() || null
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-stack">
      <div className="flex flex-col gap-stack-tight">
        <label htmlFor={modeId} className={LABEL}>
          Default mode
        </label>
        <select id={modeId} className={FIELD} value={mode} onChange={(e) => setMode(e.target.value as Mode | '')}>
          <option value="">Ask each time</option>
          <option value="plan">Plan: show the spec first</option>
          <option value="execute">Execute: carry out the spec</option>
        </select>
      </div>
      <div className="flex flex-col gap-stack-tight">
        <label htmlFor={modelId} className={LABEL}>
          Target model
        </label>
        <input
          id={modelId}
          className={FIELD}
          value={model}
          onChange={(e) => setModel(e.target.value)}
          maxLength={100}
          placeholder="For example: opus"
          autoComplete="off"
          aria-describedby={hintId}
        />
        <p id={hintId} className={HINT}>
          The model that will carry out the specs, if you have one in mind.
        </p>
      </div>
      <div className="flex flex-col gap-stack-tight">
        <label htmlFor={playbookId} className={LABEL}>
          Playbook
        </label>
        <textarea
          id={playbookId}
          className={AREA}
          rows={6}
          value={playbook}
          onChange={(e) => setPlaybook(e.target.value)}
          maxLength={MAX_PLAYBOOK}
          aria-describedby={`${hintId}-playbook`}
        />
        <p id={`${hintId}-playbook`} className={HINT}>
          Rules added to every spec you generate. {playbook.length} of {MAX_PLAYBOOK} characters.
        </p>
      </div>
      <div>
        <Button type="submit" disabled={busy !== null}>
          {busy === 'settings' ? 'Saving…' : 'Save defaults'}
        </Button>
      </div>
    </form>
  );
}

function PasskeyList({
  passkeys,
  busy,
  onRemove
}: {
  passkeys: Passkey[];
  busy: string | null;
  onRemove: (id: string) => void;
}) {
  const only = passkeys.length <= 1;
  return (
    <>
      <ul className="divide-y rounded-lg border">
        {passkeys.map((p) => (
          <li
            key={p.id}
            className="flex flex-col gap-stack-tight p-inset-x sm:flex-row sm:items-center sm:justify-between sm:gap-stack"
          >
            <div className="flex min-w-0 flex-col">
              <span className="font-medium wrap-anywhere">{p.name}</span>
              <span className={HINT}>
                Added {when(p.created_at)} · {p.last_used_at === null ? 'Not used yet' : `Last used ${when(p.last_used_at)}`}
              </span>
            </div>
            <ConfirmAction
              label={
                <>
                  Remove<span className="sr-only"> {p.name}</span>
                </>
              }
              question="Remove this passkey? You will no longer sign in with it."
              confirmLabel="Remove passkey"
              disabled={only || busy !== null}
              onConfirm={() => onRemove(p.id)}
            />
          </li>
        ))}
      </ul>
      {only && <p className={HINT}>Add another passkey before you remove this one. An account needs at least one.</p>}
    </>
  );
}

function PasskeyForm({ busy, onAdd }: { busy: string | null; onAdd: (name: string) => void }) {
  const id = useId();
  const [name, setName] = useState('');
  function submit(e: SyntheticEvent<HTMLFormElement>) {
    e.preventDefault();
    const clean = name.trim();
    if (!clean) return;
    onAdd(clean);
    setName('');
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-stack-tight sm:flex-row sm:items-end">
      <div className="flex min-w-0 flex-1 flex-col gap-stack-tight">
        <label htmlFor={id} className={LABEL}>
          Name for the new passkey
        </label>
        <input
          id={id}
          className={FIELD}
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          pattern=".*\S.*"
          maxLength={64}
          placeholder="For example: work laptop"
          autoComplete="off"
        />
      </div>
      <Button type="submit" variant="outline" disabled={busy !== null}>
        Add passkey
      </Button>
    </form>
  );
}

function CreateAccount({ busy, onCreate }: { busy: string | null; onCreate: (name: string) => void }) {
  const id = useId();
  const [name, setName] = useState('');
  function submit(e: SyntheticEvent<HTMLFormElement>) {
    e.preventDefault();
    const clean = name.trim();
    if (!clean) return;
    onCreate(clean);
  }
  return (
    <div className={CARD}>
      <h2 className="text-title font-semibold tracking-tight">New here?</h2>
      <form onSubmit={submit} className="flex flex-col gap-stack">
        <div className="flex flex-col gap-stack-tight">
          <label htmlFor={id} className={LABEL}>
            Display name
          </label>
          <input
            id={id}
            className={FIELD}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            pattern=".*\S.*"
            maxLength={64}
            autoComplete="name"
          />
        </div>
        <div>
          <Button type="submit" disabled={busy !== null}>
            Create account with a passkey
          </Button>
        </div>
      </form>
    </div>
  );
}

function DeleteAccount({ name, busy, onDelete }: { name: string; busy: string | null; onDelete: () => void }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  if (!open) {
    return (
      <div>
        <Button variant="destructive" onClick={() => setOpen(true)} disabled={busy !== null}>
          Delete account
        </Button>
      </div>
    );
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (typed === name) onDelete();
      }}
      className="flex flex-col gap-stack rounded-lg border p-inset-x"
    >
      <p className="text-small">
        This deletes your account, its passkeys, tokens and settings. It cannot be undone.
      </p>
      <div className="flex flex-col gap-stack-tight">
        <label htmlFor={id} className={LABEL}>
          Type <span className="font-mono">{name}</span> to confirm
        </label>
        <input
          id={id}
          className={FIELD}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoComplete="off"
        />
      </div>
      <div className="flex flex-wrap gap-stack-tight">
        <Button type="submit" variant="destructive" disabled={typed !== name || busy !== null}>
          Delete account
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
