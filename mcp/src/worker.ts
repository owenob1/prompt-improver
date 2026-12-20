import { handleRequest, type Env } from './app.js';

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return handleRequest(request, env, ctx);
  }
} satisfies ExportedHandler<Env>;
