# Contributing

Thanks for helping improve YouTube Magic Subtitle.

1. Open an issue to describe a bug or proposed change, including the Chrome version and a sample video URL when relevant. Do not include API keys or private captions.
2. Run `npm ci` and `npm run check` before submitting a pull request.
3. For caption or playback changes, also run `npm run test:e2e`. Install its browser once with `npx playwright install chromium`.
4. Keep new permissions narrow and update [the privacy policy](docs/PRIVACY.md) when data handling changes.
5. Explain the user-visible change and how you tested it in the pull request.

The extension uses WXT, TypeScript, Vitest, and Playwright. Source files are in `src/` and `entrypoints/`; fixture tests are in `tests/`. Local builds are in `dist/` and are not committed.
