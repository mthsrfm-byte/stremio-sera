import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { topics, topicVideos, topicReader } from '../src/js/lib/nsfwTopics.js';

// Exerce os parsers, a paginação e as rotas reais sem abrir as portas do serviço da TV.
function service() {
  const src = fs.readFileSync(new URL('../remote/tv-service.js', import.meta.url), 'utf8');
  const env = { require: createRequire(import.meta.url), Buffer, setTimeout, clearTimeout, process: { on() {} } };
  vm.runInNewContext(src.slice(0, src.indexOf('var addonServer =')), env);
  return env;
}
function request(svc, path) {
  return new Promise((resolve) => svc.addonRoute(path, { writeHead() {}, end(body) { resolve(JSON.parse(body)); } }));
}
const entry = { addon: { manifest: { id: 'seraflix.xvideos' } }, catalog: { type: 'movie', extra: [{ name: 'skip' }, { name: 'sort', options: ['top-month', 'views'] }] } };
const yes = () => true;
const meta = (id, name) => ({ id, name });

test('tema, compilações, alias, fonte compatível e paginação por quantidade bruta', async () => {
  for (const topic of topics) {
    const calls = [];
    const fetch = async (_, x) => {
      calls.push(x);
      if (x.skip) return [];
      if (x.sort === 'views') return [meta('2', topic.alias + ' compilation'), meta('3', 'unrelated compilation')];
      return [meta('1', topic.query), meta('4', topic.query + ' compilation'), meta('bad', topic.query + ' compilation')];
    };
    const available = (_, id) => id !== 'bad';
    const row = await topicVideos([entry], topic, true, fetch, yes, 20, available);
    assert.deepEqual(row.map((m) => m.id), ['4', '2']);
    assert.ok(calls.every((x) => x.orientation === 'gay'));
    assert.deepEqual(calls.map((x) => x.skip || 0), [0, 0, 3, 2]);
    const grid = topicReader(entry, topic, false, fetch, yes, 2, available);
    assert.deepEqual((await grid()).map((m) => m.id), ['1', '4']);
    assert.deepEqual((await grid()).map((m) => m.id), ['2']);
    assert.deepEqual(await grid(), []);
  }
});

test('lista do pornhub usa apenas os resultados da busca e a capa lazy do próprio link', () => {
  const ph = service().TUBES.ph;
  const card = (id) => '<li data-video-vkey="' + id + '"><a href="/view_video.php?viewkey=' + id +
    '" title="video ' + id + '"><img src="data:image/gif;base64,AA" data-src="//img.phncdn.com/' + id + '.jpg"></a></li>';
  const html = '<ul id="videoSearchResult">' + card('match') + '</ul><ul>' + card('suggestion') + '</ul>';
  const [m] = ph.parseList(html, 'ph-search');
  assert.equal(m.id, 'ph:match');
  assert.equal(m.name, 'video match');
  assert.equal(m.poster, 'https://img.phncdn.com/match.jpg');
  assert.equal(ph.parseList(html.replace(card('match'), ''), 'ph-search').length, 0);
});

test('xvideos seleciona o link do vídeo e renova a fonte mesmo depois de ler a ficha', async () => {
  const svc = service();
  const [m] = svc.TUBES.xv.parseList('<div id="video_12"><a href="/channel/test"></a><a href="/video.abc/test" title="test"><img data-src="//img.xvideos-cdn.com/12.jpg"></a></div>');
  assert.equal(m.id, 'xv:/video.abc/test');
  assert.equal(m.poster, 'https://img.xvideos-cdn.com/12.jpg');
  let reads = 0;
  svc.fetchText = (url, cb) => {
    assert.equal(url, 'https://www.xvideos.com/video.abc/test');
    cb(null, 'html5player.setVideoUrlLow( "https://cdn.xvideos-cdn.com/file.mp4?generation=' + (++reads) + '" );');
  };
  const path = '/movie/' + encodeURIComponent(m.id) + '.json';
  await request(svc, '/xv/meta' + path);
  const first = await request(svc, '/xv/stream' + path);
  const second = await request(svc, '/xv/stream' + path);
  assert.match(first.streams[0].url, /generation=2$/);
  assert.match(second.streams[0].url, /generation=3$/);
});

test('pornhub usa a playlist adaptativa quando a primeira qualidade falha', async () => {
  const svc = service();
  svc.fetchText = (_, cb) => cb(null, '"mediaDefinitions" : ' + JSON.stringify([
    {format:'hls',quality:'1080',videoUrl:'https://a.phncdn.com/missing.m3u8'},
    {format:'hls',quality:[720,480],videoUrl:'https://a.phncdn.com/master.m3u8'},
  ]));
  svc.urlOk = (url, cb) => cb(url.endsWith('/master.m3u8'));
  const r = await request(svc, '/ph/stream/movie/ph%3Aabc.json');
  assert.equal(r.streams[0].url, 'https://a.phncdn.com/master.m3u8');
  assert.match(r.streams[1].url, /127\.0\.0\.1.*master\.m3u8/);
});
