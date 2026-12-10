import assert from 'node:assert/strict';
import { test } from 'node:test';

globalThis.__KAI_WEB__ = false;
globalThis.__KAI_FIRETV__ = true;

const storage = new Map();
globalThis.window = {
  localStorage: {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  },
};

const { fireAudioRisk, parse, rememberStream, rememberedStream, smartPick } = await import('../src/js/lib/streaminfo.js');

const source = (title, name = '[RD+]') => ({ name, title, url: 'https://example.test/video' });
const dolby = source('Filme.1080p.H264.DDP5.1.Atmos.Dublado.mkv');
const aac = source('Filme.720p.H264.AAC.mp4', 'Link direto');

test('reconhece os nomes de Dolby e DTS sem confundir Atmos com TrueHD', () => {
  for (const [label, codec] of [
    ['DD5.1', 'ac3'], ['AC-3', 'ac3'], ['DD+5.1', 'eac3'], ['Dolby.Digital.Plus', 'eac3'],
    ['DDP5.1.Atmos', 'eac3'], ['TrueHD.Atmos', 'truehd'], ['DTS-HD', 'dts'], ['Atmos', 'atmos'],
  ]) {
    const stream = source(`Filme.1080p.${label}.mkv`);
    assert.equal(parse(stream).audio, codec);
    assert.equal(fireAudioRisk(stream), true);
  }
  assert.equal(fireAudioRisk(aac), false);
});

test('Fire TV prefere AAC de link direto ao debrid dublado com Dolby', () => {
  assert.equal(smartPick([dolby, aac], false, 100).stream, aac);
  assert.equal(smartPick([dolby], false, 100).stream, dolby);
  assert.equal(smartPick([dolby, source('Filme.2160p.AV1.AAC')], false, 100).stream, dolby);
});

test('retomar não pula a seleção de fontes por causa de uma fonte Dolby antiga', () => {
  rememberStream('filme', dolby);
  assert.equal(rememberedStream('filme', [dolby, aac]), null);
  rememberStream('filme', aac);
  assert.equal(rememberedStream('filme', [dolby, aac]), aac);
});
