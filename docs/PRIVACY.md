# Privacy

YouTube Magic Subtitle is local-first.

This policy describes version 0.1.0 of the extension. It applies to data processed locally as
well as data sent to a provider you choose.

## Kept in this browser profile

- **Settings** (`chrome.storage.local`): layout, subtitle mode, languages, appearance, pause
  preferences, floating position, highlight/follow toggles.
- **Saved vocabulary** (IndexedDB): the word or phrase you explicitly saved, its definition or
  your own meaning, the sentence context, the source video id/title and timestamp.
- **Lookup cache** (IndexedDB): definitions returned by a configured provider, keyed by the
  provider/model/prompt version plus the selection and its context. Expires after 30 days and
  is capped at 500 records / 5 MiB.
- **Dictionary provider configuration** (`chrome.storage.local`, restricted to trusted extension
  contexts): base URL, model id and API key, if you configured one.

## What leaves the browser

- Normal YouTube requests made by the YouTube page itself. The extension reads the caption
  metadata and payload the player already exposes; it does not proxy, forge tokens or upload
  transcripts.
- **Only if you configure a provider and explicitly look up a word/phrase**: the selected text,
  its kind, the source/target language codes, the sentence context and (if available) the
  translated sentence are sent to the base URL you entered. The provider receives your API key
  in an authorization header. No video URL, title, full transcript or browsing history is sent.
  The provider's own privacy and retention practices apply to data it receives.
- **When you save or test a provider connection**: the extension sends a fixed test phrase and
  the API key in an authorization header to that provider. No saved vocabulary is included.
- No analytics, telemetry, ads or extension backend are used. The configured AI provider is the
  only third-party service the extension contacts for optional word lookups.

The extension does not sell user data or use it for advertising, profiling, or purposes unrelated
to showing captions and vocabulary. Its use of user data follows the Chrome Web Store User Data
Policy, including the Limited Use requirements.

## Provider permission

Saving a provider requires an optional host permission for exactly that one origin, requested
from the settings page. The key is stored only after storage access is restricted to trusted
extension contexts. The key is never returned to the UI: a saved key is displayed as `********` so the
field shows that something is stored, and submitting that mask means "keep the stored key". The
key is never written to IndexedDB, exports, logs, or page HTML.

## Clearing data

- Settings page → "Remove key" deletes the provider configuration (and asks the browser to
  revoke the host permission).
- Settings page → "Clear lookup cache" empties cached definitions only; saved vocabulary stays.
- Delete individual entries in the Vocabulary page; deleting all of them removes the store.
- Removing the extension or the browser profile deletes everything listed above.

## Limits

Local storage is not encryption against a compromised device or profile. AI definitions are an
aid, not an authoritative dictionary. Uninstalling removes data; there is no cloud backup.
