import { describe, expect, it } from 'vitest';
import type { TrackCatalog, TrackDescriptor } from '@/src/core/types';
import { canonicalizeLanguage, matchLanguage, primaryLanguage, sameLanguage, scriptSubtag } from '@/src/utils/language';
import { planTracks } from '@/src/youtube/track-selection';

const track = (over: Partial<TrackDescriptor> & { id: string; language: string }): TrackDescriptor => ({
  label: over.language,
  kind: 'manual',
  translatable: true,
  ...over,
});

const catalog = (tracks: TrackDescriptor[], over: Partial<TrackCatalog> = {}): TrackCatalog => ({
  videoId: 'vid',
  tracks,
  translationLanguages: ['id', 'en', 'ja', 'zh-Hans', 'zh-Hant'],
  ...over,
});

describe('language helpers', () => {
  it('canonicalizes tags', () => {
    expect(canonicalizeLanguage('EN-us')).toBe('en-US');
    expect(canonicalizeLanguage('zh-hans')).toBe('zh-Hans');
    expect(canonicalizeLanguage('pt_br')).toBe('pt-BR');
    expect(canonicalizeLanguage('in')).toBe('id');
    expect(primaryLanguage('de-DE')).toBe('de');
    expect(scriptSubtag('zh-Hant-TW')).toBe('Hant');
  });

  it('never merges conflicting scripts', () => {
    expect(matchLanguage('zh-Hans', 'zh-Hant')).toBe('none');
    expect(matchLanguage('zh', 'zh-Hans')).toBe('primary');
    expect(matchLanguage('en-US', 'en-GB')).toBe('primary');
    expect(matchLanguage('en', 'en-US')).toBe('primary');
    expect(matchLanguage('en', 'en')).toBe('exact');
    expect(sameLanguage('zh-Hans', 'zh-Hant')).toBe(false);
  });
});

describe('planTracks', () => {
  it('prefers a manual track for an explicit language over ASR', () => {
    const c = catalog([
      track({ id: 'asr-en', language: 'en', kind: 'asr' }),
      track({ id: 'manual-en', language: 'en', kind: 'manual' }),
    ]);
    const result = planTracks({ catalog: c, sourceLanguage: 'en', targetLanguage: 'id' });
    expect(result.source?.id).toBe('manual-en');
    expect(result.target?.kind).toBe('youtube-translation');
    expect(result.target?.sourceTrackId).toBe('manual-en');
    expect(result.target?.language).toBe('id');
  });

  it('uses the ASR language as a hint to find a manual source when auto', () => {
    const c = catalog([
      track({ id: 'manual-ja', language: 'ja' }),
      track({ id: 'asr-de', language: 'de', kind: 'asr' }),
      track({ id: 'manual-de', language: 'de', kind: 'manual' }),
    ]);
    const result = planTracks({ catalog: c, sourceLanguage: 'auto', targetLanguage: 'id' });
    expect(result.source?.id).toBe('manual-de');
  });

  it('honours a trusted default source', () => {
    const c = catalog(
      [track({ id: 'a', language: 'ja' }), track({ id: 'b', language: 'ko' })],
      { defaultSourceId: 'b' },
    );
    expect(planTracks({ catalog: c, sourceLanguage: 'auto', targetLanguage: 'id' }).source?.id).toBe('b');
  });

  it('does not silently assume English', () => {
    const c = catalog([track({ id: 'a', language: 'ja' }), track({ id: 'b', language: 'ko' })]);
    expect(planTracks({ catalog: c, sourceLanguage: 'auto', targetLanguage: 'id' }).source?.language).toBe('ja');
  });

  it('returns no-caption when the catalog has no usable tracks', () => {
    const result = planTracks({ catalog: catalog([]), sourceLanguage: 'auto', targetLanguage: 'id' });
    expect(result.source).toBeUndefined();
    expect(result.notice).toMatch(/No captions/u);
  });

  it('prefers a creator-provided target track over auto-translation', () => {
    const c = catalog([
      track({ id: 'src', language: 'en' }),
      track({ id: 'tgt-manual', language: 'id' }),
      track({ id: 'tgt-asr', language: 'id', kind: 'asr' }),
    ]);
    const result = planTracks({ catalog: c, sourceLanguage: 'en', targetLanguage: 'id' });
    expect(result.target?.id).toBe('tgt-manual');
    expect(result.targetUnavailable).toBe(false);
  });

  it('falls back to an ASR target in the same language when no manual target exists', () => {
    const c = catalog([track({ id: 'src', language: 'en' }), track({ id: 'tgt-asr', language: 'id', kind: 'asr' })]);
    expect(planTracks({ catalog: c, sourceLanguage: 'en', targetLanguage: 'id' }).target?.id).toBe('tgt-asr');
  });

  it('reports translation-unavailable when target is not advertised and no track exists', () => {
    const c = catalog([track({ id: 'src', language: 'en' })], { translationLanguages: ['ja'] });
    const result = planTracks({ catalog: c, sourceLanguage: 'en', targetLanguage: 'id' });
    expect(result.target).toBeUndefined();
    expect(result.targetUnavailable).toBe(true);
    expect(result.source?.id).toBe('src');
  });

  it('does not translate an untranslatable source', () => {
    const c = catalog([track({ id: 'src', language: 'en', translatable: false })]);
    const result = planTracks({ catalog: c, sourceLanguage: 'en', targetLanguage: 'id' });
    expect(result.targetUnavailable).toBe(true);
  });

  it('detects same-language selection and renders a single line', () => {
    const c = catalog([track({ id: 'src', language: 'en-US' })]);
    const result = planTracks({ catalog: c, sourceLanguage: 'en-US', targetLanguage: 'en-GB' });
    expect(result.sameLanguage).toBe(true);
    expect(result.target).toBeUndefined();
  });

  it('labels a primary-language fallback instead of pretending it is exact', () => {
    const c = catalog([track({ id: 'src', language: 'en' }), track({ id: 'pt', language: 'pt-PT' })]);
    const result = planTracks({ catalog: c, sourceLanguage: 'en', targetLanguage: 'pt-BR' });
    expect(result.target?.id).toBe('pt');
    expect(result.notice).toContain('pt-PT');
  });

  it('never treats a synthetic translation descriptor as a native source', () => {
    const c = catalog([
      track({ id: 'src', language: 'en' }),
      track({ id: 'synthetic', language: 'id', kind: 'youtube-translation', sourceTrackId: 'src' }),
    ]);
    const result = planTracks({ catalog: c, sourceLanguage: 'id', targetLanguage: 'id' });
    expect(result.source?.kind).toBe('manual');
    expect(result.source?.id).toBe('src');
  });

  it('scopes synthetic target ids to video, source track and target', () => {
    const c = catalog([track({ id: 'src', language: 'en' })]);
    const result = planTracks({ catalog: c, sourceLanguage: 'en', targetLanguage: 'id' });
    expect(result.target?.id).toBe('vid:src:id');
  });

  it('resolves an explicit per-video track id when present in the catalog', () => {
    const c = catalog([track({ id: 'manual-en', language: 'en' }), track({ id: 'manual-en-2', language: 'en' })]);
    expect(planTracks({ catalog: c, sourceLanguage: 'manual-en-2', targetLanguage: 'id' }).source?.id).toBe('manual-en-2');
  });

  it('is deterministic for ambiguous catalogs', () => {
    const c = catalog([track({ id: 'a', language: 'ja' }), track({ id: 'b', language: 'ko' })]);
    const runs = Array.from({ length: 5 }, () => planTracks({ catalog: c, sourceLanguage: 'auto', targetLanguage: 'id' }));
    expect(new Set(runs.map((r) => r.source?.id)).size).toBe(1);
  });
});
