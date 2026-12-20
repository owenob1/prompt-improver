// Node stand-in for the workerd-only module, so tests can import @cloudflare/workers-oauth-provider.
export class WorkerEntrypoint<Env = unknown> {
  constructor(
    protected ctx: unknown,
    protected env: Env
  ) {}
}
