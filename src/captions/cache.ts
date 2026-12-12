/**
 * Bounded in-memory caption cache. Never persists URLs or caption text.
 * Evicts by insertion order once track-count or size limits are hit.
 */
import type { CaptionTrack, TrackDescriptor } from '@/src/core/types';
import { LIMITS } from '@/src/utils/limits';

export function trackCacheKey(videoId: string, track: TrackDescriptor): string {
  return [videoId, track.id, track.kind, track.language, track.sourceTrackId ?? ''].join('|');
}

function estimateBytes(track: CaptionTrack): number {
  let bytes = track.descriptor.id.length + track.descriptor.language.length + 64;
  for (const cue of track.cues) bytes += cue.text.length * 2 + 48;
  return bytes;
}

export class CaptionCache {
  private readonly entries = new Map<string, CaptionTrack>();
  private bytes = 0;
  private readonly maxTracks: number;
  private readonly maxBytes: number;

  constructor(maxTracks: number = LIMITS.cueCacheMaxTracks, maxBytes: number = LIMITS.cueCacheMaxBytes) {
    this.maxTracks = maxTracks;
    this.maxBytes = maxBytes;
  }

  get size(): number {
    return this.entries.size;
  }

  get(key: string): CaptionTrack | undefined {
    const found = this.entries.get(key);
    if (found) {
      // Refresh recency: re-insert at the end.
      this.entries.delete(key);
      this.entries.set(key, found);
    }
    return found;
  }

  /** Returns true when the track is now cached. Oversized tracks run uncached. */
  set(key: string, track: CaptionTrack): boolean {
    const size = estimateBytes(track);
    if (size > this.maxBytes) return false;
    const existing = this.entries.get(key);
    if (existing) {
      this.bytes -= estimateBytes(existing);
      this.entries.delete(key);
    }
    this.entries.set(key, track);
    this.bytes += size;
    while (this.entries.size > this.maxTracks || this.bytes > this.maxBytes) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      const evicted = this.entries.get(oldest.value);
      if (!evicted) break;
      this.bytes -= estimateBytes(evicted);
      this.entries.delete(oldest.value);
    }
    return this.entries.has(key);
  }

  clear(): void {
    this.entries.clear();
    this.bytes = 0;
  }
}
