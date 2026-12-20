import { Loader2, Sparkles } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { CopyButton } from '@/components/CopyButton';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { TRY_EXAMPLES } from '@/lib/site';

// The homepage "try it" box. POST /api/try runs one generation on Workers AI and returns the spec
// with the server's own validation, so a visitor sees the output before connecting anything.

const AREA =
  'w-full min-w-0 resize-y rounded-md border bg-background px-inset-x py-inset-y text-body shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30';

interface TryResult {
  spec: string;
  passed: boolean;
  errors: string[];
  warnings: string[];
  model: string;
}

type State =
  | { kind: 'idle' }
  | { kind: 'busy'; started: number }
  | { kind: 'done'; result: TryResult }
  | { kind: 'error'; message: string };

export function TryIt() {
  const id = useId();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [maxChars, setMaxChars] = useState(2000);
  const [request, setRequest] = useState('');
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [elapsed, setElapsed] = useState(0);
  const output = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetch('/api/try', { headers: { accept: 'application/json' } })
      .then((r) => (r.ok ? r.json() : { enabled: false }))
      .then((b: { enabled?: boolean; max_chars?: number }) => {
        setEnabled(Boolean(b.enabled));
        if (typeof b.max_chars === 'number') setMaxChars(b.max_chars);
      })
      .catch(() => setEnabled(false));
  }, []);

  useEffect(() => {
    if (state.kind !== 'busy') return;
    const t = setInterval(() => setElapsed(Math.round((Date.now() - state.started) / 1000)), 1000);
    return () => clearInterval(t);
  }, [state]);

  async function improve() {
    const text = request.trim();
    if (!text) return;
    setElapsed(0);
    setState({ kind: 'busy', started: Date.now() });
    try {
      const res = await fetch('/api/try', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ request: text })
      });
      const body = (await res.json().catch(() => ({}))) as Partial<TryResult> & { error?: string };
      if (!res.ok || typeof body.spec !== 'string') {
        setState({ kind: 'error', message: body.error ?? `The server answered ${res.status}. Try again.` });
        return;
      }
      setState({ kind: 'done', result: body as TryResult });
      requestAnimationFrame(() => output.current?.focus());
    } catch {
      setState({ kind: 'error', message: 'Could not reach the server. Check your connection and try again.' });
    }
  }

  if (enabled === false) {
    return (
      <p className="text-muted-foreground">
        Trying it here is switched off right now. Connect the server below and ask your agent to improve a request.
      </p>
    );
  }

  const busy = state.kind === 'busy';
  return (
    <div className="flex flex-col gap-stack">
      <form
        className="flex flex-col gap-stack-tight"
        onSubmit={(e) => {
          e.preventDefault();
          void improve();
        }}
      >
        <label htmlFor={id} className="font-medium">
          Your rough request
        </label>
        <textarea
          id={id}
          className={AREA}
          rows={3}
          value={request}
          maxLength={maxChars}
          placeholder="e.g. add a dark mode toggle to settings and remember the choice"
          onChange={(e) => setRequest(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void improve();
            }
          }}
          aria-describedby={`${id}-hint`}
        />
        <div className="flex flex-wrap items-center gap-stack-tight">
          <span className="text-small text-muted-foreground">Examples:</span>
          {TRY_EXAMPLES.map((ex) => (
            <Button key={ex} type="button" variant="outline" size="sm" disabled={busy} onClick={() => setRequest(ex)}>
              {ex}
            </Button>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-stack-tight">
          <p id={`${id}-hint`} className="text-small text-muted-foreground">
            No sign-in. A free model writes the spec here; your own agent writes a better one over MCP.
          </p>
          <Button type="submit" disabled={busy || !request.trim() || enabled === null}>
            {busy ? <Loader2 aria-hidden className="animate-spin" /> : <Sparkles aria-hidden />}
            {busy ? `Writing spec… ${elapsed}s` : 'Improve it'}
          </Button>
        </div>
      </form>

      <div aria-live="polite">
        {state.kind === 'error' && <p className="text-destructive">{state.message}</p>}
        {state.kind === 'busy' && elapsed >= 8 && (
          <p className="text-small text-muted-foreground">Still working: a full spec usually takes 15 to 40 seconds.</p>
        )}
      </div>

      {state.kind === 'done' && (
        <div ref={output} tabIndex={-1} className="flex flex-col gap-stack-tight outline-none">
          <div className="flex flex-wrap items-center justify-between gap-stack-tight">
            <div className="flex flex-wrap items-center gap-stack-tight">
              <span className="font-medium">Improved spec</span>
              <Badge variant={state.result.passed ? 'secondary' : 'destructive'}>
                {state.result.passed ? 'Passed validation' : 'Failed validation'}
              </Badge>
              {state.result.warnings.length > 0 && (
                <Badge variant="outline">
                  {state.result.warnings.length} warning{state.result.warnings.length === 1 ? '' : 's'}
                </Badge>
              )}
            </div>
            <CopyButton value={state.result.spec} label="Copy spec" />
          </div>
          <pre className="max-h-screen overflow-auto rounded-lg border bg-muted px-inset-x py-inset-y font-mono text-code whitespace-pre-wrap wrap-anywhere">
            <code>{state.result.spec}</code>
          </pre>
          {(state.result.errors.length > 0 || state.result.warnings.length > 0) && (
            <ul className="flex list-disc flex-col gap-inset-tight pl-gutter text-small text-muted-foreground">
              {state.result.errors.map((e) => (
                <li key={`e${e}`} className="text-destructive">
                  {e}
                </li>
              ))}
              {state.result.warnings.map((w) => (
                <li key={`w${w}`}>{w}</li>
              ))}
            </ul>
          )}
          <p className="text-small text-muted-foreground">
            Paste it into your coding agent as the task. Written by {state.result.model.replace(/^@cf\//, '')}.
          </p>
        </div>
      )}
    </div>
  );
}
