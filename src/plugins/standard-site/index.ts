/**
 * Descriptor for the standard.site syndication plugin. Pass `standardSite()`
 * to the EmDash integration's `plugins` array; EmDash bundles `./plugin.ts`.
 */
import type { PluginDescriptor } from 'emdash';

export const PLUGIN_ID = 'standard-site';
export const PLUGIN_VERSION = '1.0.0';

export function standardSite(): PluginDescriptor {
  return {
    id: PLUGIN_ID,
    version: PLUGIN_VERSION,
    displayName: 'standard.site syndication',
    description: 'Publishes a site.standard.document record to the AT Protocol when a post is published.',
    format: 'native',
    entrypoint: '/src/plugins/standard-site/plugin.ts',
    capabilities: ['content:read', 'network:request'],
    allowedHosts: ['bsky.social'],
  };
}
