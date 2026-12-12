/**
 * Version history shown in Settings -> Changelog.
 * Keep the package version, manifest version, and this list in sync for each
 * release. Append entries rather than editing a released version.
 */

export interface ChangelogEntry {
  version: string;
  date: string;
  changes: string[];
}

/** Baseline version; the manifest and package.json are the source of truth at runtime. */
export const BASELINE_VERSION = '0.1.0';

export const CHANGELOG: ChangelogEntry[] = [
  {
    version: '0.1.0',
    date: '2026-12-11',
    changes: [
      'Dual subtitles from the video’s own caption tracks, original above translation.',
      'Original-only and translation-only modes, language pickers with search.',
      'Native, floating (draggable) and transcript panel layouts.',
      'Caption recovery: bounded retries and a Recheck control in the player and popup.',
      'Word click and phrase selection with a local meaning, saved to vocabulary.',
      'Vocabulary library in settings: search, filters, edit, delete, export, import.',
      'Saved words show their stored meaning and AI explanation without asking again.',
      'Optional ChatGPT-compatible AI Provider for automatic meanings, with masked key.',
      'Settings as a sidebar; light and dark themes; keyboard accessible controls.',
      'Changelog menu and version display.',
    ],
  },
];
