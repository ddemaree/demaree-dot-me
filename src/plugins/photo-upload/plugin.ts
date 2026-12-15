import { definePlugin } from 'emdash';

export function createPlugin() {
  return definePlugin({
    id: 'photo-upload',
    version: '0.1.0',
    admin: {
      // The real module path is set by the descriptor (index.ts); here it only
      // marks the plugin as having React admin pages.
      entry: 'photo-upload/admin',
      pages: [{ path: '/upload', label: 'Upload photos', icon: 'upload', group: 'Photos' }],
    },
  });
}

export default createPlugin;
