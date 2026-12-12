import { defineConfig } from 'wxt';

export default defineConfig({
  srcDir: '.',
  outDir: 'dist',
  manifest: {
    name: 'YouTube Magic Subtitle',
    description: 'Original and translated YouTube captions in one player, with word lookups and a local vocabulary.',
    permissions: ['storage'],
    optional_host_permissions: ['https://*/*'],
    minimum_chrome_version: '114',
    icons: {
      16: 'icon-16.png',
      32: 'icon-32.png',
      48: 'icon-48.png',
      128: 'icon-128.png',
    },
    action: {
      default_icon: {
        16: 'icon-16.png',
        32: 'icon-32.png',
      },
    },
  },
});
