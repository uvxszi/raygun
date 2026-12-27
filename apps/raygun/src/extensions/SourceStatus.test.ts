import { webSupport } from './webSupport';

it('only suggests a relay for supported kinds and non-PDF sources', () => {
  expect(webSupport('dev.raygun.radio-browser', ['radio.directory'], false)).toBe('direct');
  expect(webSupport('dev.raygun.radio-browser', ['radio.directory'], true, true)).toBe('relay');
  expect(webSupport('dev.raygun.open-beelden', ['video.source'], false)).toBe('needsRelay');
  expect(webSupport('dev.raygun.open-beelden', ['video.source'], true)).toBe('relay');
  expect(webSupport('dev.raygun.archive-books', ['novel.source'], true)).toBe('appOnly');
  expect(webSupport('other', ['unknown'], true)).toBe('appOnly');
  expect(webSupport('other', ['radio.directory'], true)).toBe('unverified');
});
