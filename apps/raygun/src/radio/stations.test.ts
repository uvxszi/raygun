import { clearRadioHistory, heard, useRadioHistory } from './history';
import { asStation, manualStation, readStations, streamAddress, withBackups } from './stations';
import { stationTrack } from './useRadio';

describe('station import and playback history', () => {
  afterEach(clearRadioHistory);

  it('accepts M3U and PLS in playlist order, preserving full stream addresses', () => {
    const entries = readStations(
      '\uFEFF#EXTM3U\r\n#EXTINF:-1,First FM\nhttps://EXAMPLE.com/Live?t=a\nhttps://example.com/Live?t=a\nhttps://example.com/live?t=a\n#EXTINF:-1,Last\nhttps://s.test/jazz.m3u8?key=abc',
    );
    expect(entries.map((s) => s.name)).toEqual(['First FM', 'example.com', 'Last']);
    expect(entries[2]?.hls).toBe(true);
    const pls = readStations(
      '[playlist]\nTitle2=Two\nFile2=https://a.test/b\nFile1=https://a.test/a\nTitle1=One\n',
    );
    expect(pls.map((s) => s.name)).toEqual(['One', 'Two']);
    expect(readStations('#EXTM3U\n#EXT-X-TARGETDURATION:8\nhttps://a.test/a.ts')).toEqual([]);
    expect(
      readStations('file:///disk\ncontent://file\njavascript:void(0)\nhttp://localhost/test'),
    ).toEqual([]);
    expect(streamAddress('https://login:secret@example.test/live')).toBeNull();
  });

  it('only matches backups sharing a station homepage, country and full name', () => {
    const one = {
      ...manualStation('https://a.test/stream', 'Jazz'),
      homepage: 'https://jazz.test/',
      countryCode: 'GB',
    };
    const two = { ...one, url: 'https://b.test/live', hls: true };
    const grouped = withBackups([
      one,
      two,
      { ...one, countryCode: 'US', url: 'https://c.test/live' },
    ]);
    expect(grouped[0]?.alternates).toEqual([{ url: two.url, hls: true }]);
    expect(grouped[2]?.alternates).toBeUndefined();
    expect(asStation(stationTrack(grouped[0]!))?.alternates).toEqual(grouped[0]?.alternates);
  });

  it('deduplicates reconnects and bounds and clears local listening history', () => {
    const first = manualStation('https://example.test/1', 'Jazz FM');
    heard(first, 'An artist - Song');
    heard(first, 'An artist - Song');
    expect(useRadioHistory.getState().songs).toHaveLength(1);
    for (let i = 0; i < 110; i++)
      heard(manualStation('https://example.test/' + i, 'Radio ' + i), 'Track ' + i);
    expect(useRadioHistory.getState().stations).toHaveLength(30);
    expect(useRadioHistory.getState().songs).toHaveLength(100);
    clearRadioHistory();
    expect(useRadioHistory.getState().songs).toHaveLength(0);
  });
});
