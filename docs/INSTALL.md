# Local install (unpacked)

```bash
npm ci                # first time: npm install
npx playwright install chromium   # only for automated browser tests
npm run check         # typecheck + lint + unit/DOM tests + build
# or
npx wxt build         # writes dist/chrome-mv3
```

Load in Chrome/Chromium (desktop, MV3):

1. Open `chrome://extensions`.
2. Enable Developer mode.
3. "Load unpacked" → select `dist/chrome-mv3`.
4. Open a YouTube watch page with captions, click the toolbar icon, enable subtitles.

Use a separate browser profile for testing; the extension only matches
`https://www.youtube.com/*` and requests the `storage` permission. An optional
provider host permission is requested only when you configure an AI provider.

## Automated tests

```bash
npm run test          # unit + DOM (jsdom, fake-indexeddb)
npm run test:e2e      # fixture browser harness, isolated profile, no network
```

The e2e harness intercepts `https://www.youtube.com/**` and serves local fixtures; it never
contacts YouTube or any provider.
