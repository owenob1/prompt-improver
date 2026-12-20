import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Inline the provider so the alias reaches its import of the workerd-only module.
  test: { server: { deps: { inline: ['@cloudflare/workers-oauth-provider'] } } },
  resolve: {
    alias: { 'cloudflare:workers': fileURLToPath(new URL('./test/stubs/cloudflare-workers.ts', import.meta.url)) }
  }
});
