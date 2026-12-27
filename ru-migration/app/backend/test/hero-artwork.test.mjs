import test from 'node:test';
import assert from 'node:assert/strict';
import { loadBaseArtwork, loadAllBaseArtwork } from '../../web/winter-season.js';

test('ordinary artwork loads only on fallback and is not requested twice', () => {
  let requests = 0;
  let src = null;
  const image = {
    dataset: { baseSrc: '/assets/volna-banner-01.jpg' },
    getAttribute: () => src,
    set src(value) { src = value; requests++; },
  };
  const slide = { querySelector: () => image };
  assert.equal(requests, 0);
  loadBaseArtwork(slide);
  loadBaseArtwork(slide);
  assert.equal(src, image.dataset.baseSrc);
  assert.equal(requests, 1);
});

test('non-seasonal initialization loads each ordinary slide', () => {
  let count = 0;
  const slide = { querySelector: () => ({ dataset: { baseSrc: '/base.jpg' }, getAttribute: () => null, set src(_) { count++; } }) };
  loadAllBaseArtwork({ querySelectorAll: () => [slide, slide] });
  assert.equal(count, 2);
});
