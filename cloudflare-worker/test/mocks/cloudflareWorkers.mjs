/**
 * Vitest Node.js runtime mock for Cloudflare Workers built-in `cloudflare:workers` module.
 * Only aliased when process.env.VITEST === 'true' in vite.config.js.
 */
export class WorkflowEntrypoint {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
}
