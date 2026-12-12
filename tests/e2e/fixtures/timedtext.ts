/** Synthetic caption bodies for the fixture player. */
export function captionBody(tlang?: string, short = false): string {
  const cues = short
    ? [
        { start: 0, duration: 2000, text: tlang === 'id' ? 'Hai.' : 'Hi.' },
      ]
    : tlang === 'id'
      ? [
          { start: 0, duration: 1000, text: 'Belajar membutuhkan konsistensi.' },
          { start: 2000, duration: 1000, text: 'Kalimat kedua.' },
        ]
      : [
          { start: 0, duration: 1000, text: 'Learning requires consistency.' },
          { start: 1000, duration: 1000, text: 'A second sentence.' },
        ];
  return JSON.stringify({
    wireMagic: 'pb3',
    events: cues.map((cue) => ({
      tStartMs: cue.start,
      dDurationMs: cue.duration,
      segs: [{ utf8: cue.text }],
    })),
  });
}
