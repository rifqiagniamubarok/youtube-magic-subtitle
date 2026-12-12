# YouTube Magic Subtitle

![YouTube Magic Subtitle banner](assets/brand/banner.svg)

An open source Chrome extension for learning from YouTube captions. Show original and translated subtitles together, look up words in context, and save vocabulary in your browser.

![Extension settings](assets/store/screenshot-languages.png)

## Features

- Original, translated, or dual captions, with source and target language controls.
- Player, floating, and transcript layouts; appearance and playback controls.
- Click a word or select a phrase to save it with its sentence and video timestamp.
- Local vocabulary with search, edit, JSON export, and import.
- Optional AI definitions through an OpenAI-compatible provider you configure yourself.

Caption availability and translation depend on what YouTube makes available for a particular video. The optional AI provider requires your own API key and explicit consent.

## Install from source

Requires Node.js 20 or newer and desktop Chrome or Chromium.

```bash
npm ci
npm run build
```

Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select `dist/chrome-mv3`. Open a YouTube watch page with captions, then use the extension toolbar button to enable subtitles. See [local install instructions](docs/INSTALL.md) for more detail.

## Development

```bash
npm run check        # types, lint, unit and DOM tests, build
npm run test:e2e     # isolated browser tests using local fixtures
npm run package:store
```

The build output and store ZIP stay local and are ignored by Git. The icon source is [public/icon.svg](public/icon.svg); `npm run icons:generate` recreates its PNG sizes. The browser tests use controlled caption fixtures and do not contact YouTube or an AI provider.

## Privacy

Settings, saved vocabulary, and a configured provider key stay in the browser profile. Saving or testing a provider sends a fixed test phrase and your key to that provider. Word and sentence context is sent only when you enable lookups and request one. There is no account, analytics, or extension backend. Read the full [privacy policy](docs/PRIVACY.md).

## Status

Version 0.1.0 is under preparation for its first Chrome Web Store release. Automated tests pass, but live YouTube caption delivery, fullscreen behavior, and a real provider connection still need final manual checks before submission.

## Contributing

Issues and pull requests are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) before making changes.

This project is independent and is not affiliated with YouTube or Google.

## License

[MIT](LICENSE)
