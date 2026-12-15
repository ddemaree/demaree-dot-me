import { fileURLToPath } from 'node:url';
import type { PluginDescriptor } from 'emdash';

const PAGES = [{ path: '/upload', label: 'Upload photos', icon: 'upload', group: 'Photos' }];

/**
 * Site-local EmDash plugin: an "Upload photos" admin page that takes several
 * photo files at once, reads their metadata in the browser, and creates photo
 * entries through the CMS's own API with the signed-in editor's session.
 * It declares no capabilities and runs no server code.
 */
export function photoUpload(): PluginDescriptor {
  return {
    id: 'photo-upload',
    displayName: 'Photo upload',
    description: 'Upload several photos at once, with camera details read from each file.',
    version: '0.1.0',
    format: 'native',
    entrypoint: fileURLToPath(new URL('./plugin.ts', import.meta.url)),
    adminEntry: fileURLToPath(new URL('./admin.tsx', import.meta.url)),
    adminPages: PAGES,
  };
}
