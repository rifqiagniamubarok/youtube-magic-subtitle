# Why captions were intermittent, and what changed

## Symptom

Same video, same settings: sometimes subtitles appear, sometimes the overlay says
"This video has no caption tracks." A reload usually fixed it.

## Root cause

The content script starts as soon as a watch page has a `#movie_player` and a `<video>`, which can
be before YouTube has filled in the player response for that video. Two defects turned that race
into a permanent failure:

1. `readCatalog()` (MAIN world) returned an **empty catalog** when
   `getPlayerResponse().captions` was still missing. An empty catalog is indistinguishable from
   "this video has no captions".
2. `YouTubeCaptionProvider.discover()` **cached that empty catalog** for the video id. Every later
   attempt, including a Recheck-style retry, was answered from that cache. Only a page reload
   created a new content script and cleared it.

Contributing cases that produce the same empty/stale response:

- cold load: player response parsed a moment after the video element exists;
- SPA navigation: the previous video's response is still installed;
- an ad is playing: the response may not belong to the main video yet.

## Fix

- `src/youtube/page-adapter.ts`: the catalog is only returned when
  `getPlayerResponse().videoDetails.videoId` matches the requested video. Otherwise it answers
  `NOT_READY`, which is a retryable state rather than "no captions".
- `src/youtube/provider.ts`: discovery retries `NOT_READY` / `NETWORK` / `STALE_SESSION`, and an
  empty catalog is **never cached**.
- `src/captions/engine.ts`: catalog discovery has a bounded retry schedule (immediate, then 0.5 s,
  1.0 s, 1.5 s), abortable on navigation, track change or teardown. A genuinely captioned video
  therefore survives a slow player boot; a genuinely captionless video ends in `no-captions`
  after about three seconds.
- `CaptionEngine.retry()` re-runs discovery and loading for the current session without touching
  playback or settings.

## Manual recovery

Two controls, both new:

- **Overlay "Recheck"** button, shown next to the status text for `no-captions`, `error`,
  `unsupported` and `translation-unavailable`.
- **Popup "Recheck captions"** button, which sends `linguacaption:content-refresh` to the active
  tab (no `tabs` permission is used; the message only reaches the extension's own content script).

## What still ends in "no captions"

A video whose player response belongs to the right video and genuinely has no caption tracks, and
a caption request that YouTube answers with an empty body (observed in some environments).
Both are reported honestly, and Recheck re-asks without a reload.

## Evidence

- `tests/unit/provider.test.ts`: empty catalog is not cached; `NOT_READY` is retried; success after
  retry is cached.
- `tests/dom/engine.test.ts`: empty catalog is retried before `no-captions`; `retry()` recovers.
- `tests/e2e/reliability.spec.ts`: `fixture=late` (matching video, no captions yet) ends in the
  status, then Recheck renders both lines; `fixture=boot` (previous video's response) recovers.
