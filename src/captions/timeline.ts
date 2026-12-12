/**
 * Indexed active-cue lookup. Media time is the only clock.
 * Sorted start array + prefix-max-end allows binary search then a bounded scan.
 */
import type { Cue } from '@/src/core/types';

export class Timeline {
  private readonly cues: readonly Cue[];
  private readonly starts: number[];
  private readonly prefixMaxEnd: number[];

  constructor(cues: readonly Cue[]) {
    this.cues = [...cues].sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
    this.starts = this.cues.map((cue) => cue.startMs);
    this.prefixMaxEnd = [];
    let maxEnd = Number.NEGATIVE_INFINITY;
    for (const cue of this.cues) {
      maxEnd = Math.max(maxEnd, cue.endMs);
      this.prefixMaxEnd.push(maxEnd);
    }
  }

  get size(): number {
    return this.cues.length;
  }

  /** All cues with startMs <= t < endMs. */
  activeAt(timeMs: number): Cue[] {
    if (this.cues.length === 0 || !Number.isFinite(timeMs)) return [];

    // Last index whose start <= timeMs.
    let low = 0;
    let high = this.starts.length - 1;
    let last = -1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if ((this.starts[mid] as number) <= timeMs) {
        last = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    if (last < 0) return [];

    const active: Cue[] = [];
    for (let index = last; index >= 0; index -= 1) {
      if ((this.prefixMaxEnd[index] as number) <= timeMs) break;
      const cue = this.cues[index] as Cue;
      if (cue.startMs <= timeMs && timeMs < cue.endMs) active.push(cue);
    }
    return active.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  }
}
