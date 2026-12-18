/**
 * EmDash plugin runtime: syndicates posts to the AT Protocol as they are
 * published, unpublished, and deleted. Registered through `./index.ts`.
 */
import { definePlugin } from 'emdash';
import type { PluginContext } from 'emdash';
import { env } from 'node:process';
import { PLUGIN_ID, PLUGIN_VERSION } from './index';
import {
  PDS_HOST,
  removeDeletedPost,
  removeUnpublishedPost,
  syncPublishedPost,
  type SyncContext,
} from './sync';

// Each event logs in and writes over the network, which outlasts the 5-second default.
const HOOK_TIMEOUT_MS = 20_000;

function syncContext(ctx: PluginContext): SyncContext {
  const http = ctx.http;
  if (!http) throw new Error('The standard-site plugin was not granted network access.');
  return {
    fetch: (url, init) => http.fetch(url, init),
    kv: ctx.kv,
    log: ctx.log,
    // Worker secrets and variables, under the names the backfill script uses.
    credentials: {
      handle: env.STANDARD_SITE_HANDLE,
      appPassword: env.STANDARD_SITE_APP_PASSWORD,
      expectedDid: env.STANDARD_SITE_DID,
    },
  };
}

/** Syndication must never disturb publishing, so failures are logged and swallowed. */
async function guarded(ctx: PluginContext, action: string, run: (sync: SyncContext) => Promise<void>) {
  try {
    await run(syncContext(ctx));
  } catch (error) {
    ctx.log.error(`standard.site ${action} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function createPlugin() {
  return definePlugin({
    id: PLUGIN_ID,
    version: PLUGIN_VERSION,
    capabilities: ['content:read', 'network:request'],
    allowedHosts: [PDS_HOST],
    hooks: {
      'content:afterPublish': {
        timeout: HOOK_TIMEOUT_MS,
        errorPolicy: 'continue',
        handler: (event, ctx) =>
          guarded(ctx, 'publish', (sync) => syncPublishedPost(sync, event.collection, event.content)),
      },
      'content:afterUnpublish': {
        timeout: HOOK_TIMEOUT_MS,
        errorPolicy: 'continue',
        handler: (event, ctx) =>
          guarded(ctx, 'unpublish', (sync) => removeUnpublishedPost(sync, event.collection, event.content)),
      },
      'content:afterDelete': {
        timeout: HOOK_TIMEOUT_MS,
        errorPolicy: 'continue',
        handler: (event, ctx) =>
          guarded(ctx, 'delete', (sync) => removeDeletedPost(sync, event.collection, event.id)),
      },
    },
  });
}

export default createPlugin;
