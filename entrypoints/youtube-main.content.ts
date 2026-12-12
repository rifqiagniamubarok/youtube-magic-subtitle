/**
 * MAIN world: YouTube player metadata and caption payload access only.
 * No extension APIs, no storage, no arbitrary fetch, no logging.
 */
import { installPageAdapter } from '@/src/youtube/page-adapter';

export default defineContentScript({
  matches: ['https://www.youtube.com/*'],
  world: 'MAIN',
  runAt: 'document_start',
  allFrames: false,
  main() {
    installPageAdapter();
  },
});
