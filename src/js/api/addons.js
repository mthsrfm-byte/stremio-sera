// Protocolo de addons do Stremio: catálogos, metadados, streams e legendas via HTTP/JSON.
import { cachedJSON, catalogSlot, getJSON } from '../lib/http.js';
import * as stremio from './stremio.js';
import * as store from '../lib/store.js';
import { log } from '../lib/log.js';
import { t } from '../lib/i18n.js';
import { startPinnedService } from './tizenbrew.js';
import { IS_FIRETV, HAS_TV_SERVICE } from '../lib/platform.js';
import * as debrid from './debrid.js';

export const CINEMETA = 'https://v3-cinemeta.strem.io/manifest.json';
export const OPENSUBTITLES = 'https://opensubtitles-v3.strem.io/manifest.json';

let addons = null; // [{ transportUrl, manifest, base }]
debrid.setAddonSource(() => addons || []);
const listeners = [];

// Avisa quando a lista de addons muda (ex.: a da conta chegou depois do cache).
// Devolve a função que cancela o aviso.
export function onChange(fn) {
  listeners.push(fn);
  return () => {
    const i = listeners.indexOf(fn);
    if (i >= 0) listeners.splice(i, 1);
  };
}

function changed(list) {
  addons = list;
  adultMem = null; // prefixos e addons adultos dependem da lista
  streamJobs.clear();
  listeners.forEach((fn) => {
    try {
      fn();
    } catch (e) {
      /* ignore */
    }
  });
  return list;
}

// Um catálogo incompleto vindo da conta não deve impedir a abertura dos outros.
function array(value) {
  return Array.isArray(value) ? value : [];
}

function normalizeManifest(manifest) {
  const catalogs = array(manifest.catalogs)
    .filter((c) => c && c.id && c.type)
    .map((c) => Object.assign({}, c, { extra: array(c.extra).filter((e) => e && e.name) }));
  return Object.assign({}, manifest, {
    catalogs,
    resources: array(manifest.resources).filter(Boolean),
  });
}

function normalize(list) {
  return array(list)
    .filter((a) => a && typeof a.transportUrl === 'string' && a.manifest)
    .filter((a) => /^https?:/.test(a.transportUrl))
    .map((a) => ({
      transportUrl: a.transportUrl,
      manifest: normalizeManifest(a.manifest),
      base: a.transportUrl.replace(/\/manifest\.json(\?.*)?$/, ''),
      query: (a.transportUrl.match(/\/manifest\.json(\?.*)$/) || [])[1] || '',
    }));
}

function defaultAddons() {
  const urls = [CINEMETA, OPENSUBTITLES].concat(store.settings().localAddons || []);
  return Promise.all(
    urls.map((u) =>
      getJSON(u)
        .then((m) => ({ transportUrl: u, manifest: m }))
        .catch(() => null)
    )
  ).then((list) => list.filter(Boolean));
}

// Addons que o serviço do Seraflix na TV serve (XVideos e Pornhub pedidos pela própria TV).
// Entram sozinhos quando o serviço responde; fora da TV (PC, testes) simplesmente não aparecem.
// Porta própria dos addons (8092): versões antigas do serviço que o TizenBrew ainda tenha rodando
// (ele só as desliga quando a TV reinicia) ficam nas portas velhas e não atrapalham.
// SERVICE_MIN: versão do serviço que este app espera (o /api/version dele); mais velha, pede a nova.
const TUBES = ['xv', 'ph'];
// Prefixos de id desses addons: valem mesmo sem o serviço (navegador, ou a TV antes de ele ligar),
// para o que foi visto na TV e voltou pela conta não aparecer fora da aba NSFW.
const TUBE_PREFIXES = ['xv:', 'ph:'];
const TUBE_PORT = 8092;
const SERVICE_MIN = 12;
// Versão mais nova do serviço. Com uma mais velha os vídeos tocam do mesmo jeito; o app só pede
// ao TizenBrew a nova e troca os addons quando ela responder (ver awaitUpgrade e attachTubes).
const SERVICE_WANT = 19;
let upgradeTimer = null;
function awaitUpgrade(tries) {
  clearTimeout(upgradeTimer);
  if (tries > 12) return;
  upgradeTimer = setTimeout(() => {
    serviceVersion().then((v) => {
      if (v < SERVICE_WANT) return awaitUpgrade(tries + 1);
      Promise.all(TUBES.map(fetchTube)).then((list) => {
        const found = normalize(list.filter(Boolean));
        if (!found.length) return;
        tubes = found;
        if (addons) changed(withTubes(addons.filter((a) => a.transportUrl.indexOf('127.0.0.1:' + TUBE_PORT + '/') < 0)));
      });
    });
  }, 6000);
}
let tubes = null; // null: ainda procurando; [] ou lista: já respondeu
let tubeTries = 0;
// 'searching' | 'ok' | 'old' (serviço antigo, sem os addons) | 'off' (serviço não responde)
let tubeState = 'searching';

export function tubeStatus() {
  return tubeState;
}

// Fonte de um dos addons do serviço da TV (XVideos/Pornhub): cada vídeo vem com opções de
// reserva (direto e pelo serviço), e o player tenta a próxima sozinho quando uma não abre.
export function isTubeStream(s) {
  return !!(s && tubes && tubes.some((a) => a.manifest && a.manifest.name === s.addon));
}

// As URLs deste addon expiram. Só compartilhamos a consulta enquanto ela está em voo.
export function hasTemporaryTubeLinks(id) {
  return /^(ph|xv):/.test(id);
}

// Variante de uma fonte do serviço: 'tv' (passando pelo serviço da TV), 'mp4' ou 'hls' (direto).
export function tubeKind(s) {
  if (/127\.0\.0\.1:\d+\/px\//.test(String((s && s.url) || ''))) return 'tv';
  return /mp4/i.test(String((s && s.name) || '') + ' ' + String((s && s.title) || '')) ? 'mp4' : 'hls';
}

// Qual variante tocou por último em cada site: as próximas abrem direto nela. Sem histórico, o
// Pornhub começa pelo HLS passando pela TV (o link direto dele costuma não abrir na TV).
const TUBE_DEFAULT = { Pornhub: 'tv' };
export function rememberTubeKind(s) {
  if (!isTubeStream(s)) return;
  const all = store.get('tubeKind', {}) || {};
  all[s.addon] = tubeKind(s);
  store.set('tubeKind', all);
}

// Fontes do serviço com a variante que funciona na frente (o resto na ordem do serviço).
export function orderTube(list) {
  const pref = store.get('tubeKind', {}) || {};
  return list
    .map((s, i) => ({ s: s, i: i, top: tubeKind(s) === (pref[s.addon] || TUBE_DEFAULT[s.addon]) ? 0 : 1 }))
    .sort((a, b) => a.top - b.top || a.i - b.i)
    .map((x) => x.s);
}

function withTubes(list) {
  if (!tubes || !tubes.length) return list;
  return list.concat(tubes.filter((t) => !list.some((a) => a.transportUrl === t.transportUrl)));
}

function fetchTube(name) {
  const u = 'http://127.0.0.1:' + TUBE_PORT + '/' + name + '/manifest.json';
  return getJSON(u, { timeout: 3000, quiet: true }).then(
    (m) => (m && m.id ? { transportUrl: u, manifest: m } : null),
    () => null
  );
}

function serviceVersion() {
  return getJSON('http://127.0.0.1:' + TUBE_PORT + '/api/version', { timeout: 3000, quiet: true }).then(
    (v) => (v && v.version) || 0,
    () => 0
  );
}

// O serviço da TV pode ligar depois do app (TizenBrew): procura de novo a cada poucos segundos,
// e mais devagar depois, para a aba NSFW aparecer sem precisar recarregar o app.
let tubeTimer = null;
function attachTubes() {
  if (!HAS_TV_SERVICE) return; // os addons NSFW vêm do serviço da TV (127.0.0.1); no navegador e no Fire TV não existe
  if ((tubes && tubes.length) || tubeTimer) return;
  tubeTimer = true; // uma procura por vez
  Promise.all([serviceVersion()].concat(TUBES.map(fetchTube))).then((list) => {
    const version = list.shift();
    // Serviço mais velho que o app espera: não usa (os vídeos não tocariam) e pede o novo.
    const found = version >= SERVICE_MIN ? normalize(list.filter(Boolean)) : [];
    tubeTries++;
    tubeTimer = null;
    if (found.length) {
      tubes = found;
      tubeState = 'ok';
      if (addons) changed(withTubes(addons));
      if (version < SERVICE_WANT) {
        startPinnedService();
        awaitUpgrade(0);
      }
      return;
    }
    tubes = [];
    // Sem addons: um serviço mais velho que o esperado (ou sem /api/version) é "old"; um da versão
    // certa sem addons fica "off". Última pista: as versões até a 14 ainda abrem a 8090 (a nova não),
    // então a sonda acha uma antiga que não respondeu na 8092.
    const before = tubeState;
    const anyOld = (version > 0 && version < SERVICE_WANT) || list.some(Boolean);
    getJSON('http://127.0.0.1:8090/api/ip', { timeout: 3000, quiet: true })
      .then(
        () => (tubeState = 'old'),
        () => (tubeState = anyOld ? 'old' : 'off')
      )
      .then(() => {
        // Serviço velho (cache do CDN) ou parado: pede ao TizenBrew a versão exata do GitHub.
        if (tubeState === 'old' || tubeTries >= 3) startPinnedService();
      })
      .then(() => tubeState !== before && addons && changed(addons));
    tubeTimer = setTimeout(() => {
      tubeTimer = null;
      attachTubes();
    }, tubeTries < 20 ? 4000 : 30000);
  });
}

let loading = null;

export function load(force) {
  attachTubes();
  if (!force && addons) return Promise.resolve(addons);
  if (!force && loading) return loading;

  const loggedIn = stremio.isLoggedIn();
  const cached = loggedIn && stremio.cachedAddons();
  if (!force && cached && cached.length) addons = withTubes(normalize(cached));

  const request = loggedIn ? stremio.getAddonCollection() : defaultAddons();
  const pending = request.then(
    (list) => (loading === pending ? changed(withTubes(normalize(list))) : addons || []),
    (error) => {
      if (loading !== pending) return addons || [];
      if (loggedIn) log.warn('Addons: usando cache', error.message);
      return changed(withTubes(normalize(cached || [])));
    }
  );
  loading = pending;
  const finish = () => {
    if (loading === pending) loading = null;
  };
  pending.then(finish, finish);
  return !force && addons ? Promise.resolve(addons) : pending;
}

// A interface pode abrir enquanto a lista ainda carrega. O histórico espera os filtros dos addons.
export function loaded() {
  return addons !== null;
}

// No Fire TV não tem conteúdo adulto nenhum: os addons adultos da conta ficam de fora de tudo
// (catálogos, busca, detalhes, fontes). Os ids deles continuam conhecidos (adultPrefixes) para
// esconder o que vier pela biblioteca e pelo "Continuar assistindo".
export function list() {
  const all = addons || [];
  return IS_FIRETV ? all.filter((a) => !isAdult(a)) : all;
}

// O addon declara, para este recurso, um prefixo que bate com o id (não só "aceita qualquer id").
function claimsPrefix(addon, resource, id) {
  const m = addon.manifest;
  return (m.resources || []).some((r) => {
    const name = typeof r === 'string' ? r : r.name;
    const prefixes = (typeof r === 'object' && r.idPrefixes) || m.idPrefixes || [];
    return name === resource && prefixes.some((p) => p && id.indexOf(p) === 0);
  });
}

function resourceMatch(addon, resource, type, id) {
  const m = addon.manifest;
  const resources = m.resources || [];
  for (let i = 0; i < resources.length; i++) {
    const r = resources[i];
    const name = typeof r === 'string' ? r : r.name;
    if (name !== resource) continue;
    const types = (typeof r === 'object' && r.types) || m.types || [];
    if (type && types.length && types.indexOf(type) < 0) continue;
    const prefixes = (typeof r === 'object' && r.idPrefixes) || m.idPrefixes;
    if (id && prefixes && prefixes.length && !prefixes.some((p) => id.indexOf(p) === 0)) continue;
    return true;
  }
  return false;
}

export function withResource(resource, type, id) {
  const all = list().filter((a) => resourceMatch(a, resource, type, id));
  // Vídeo adulto com dono (o addon que declara o prefixo, ex.: "ph:" do Pornhub): só ele responde.
  // Addons que aceitam qualquer id (alguns de debrid) só atrasavam o Smart Choice ou traziam fontes
  // de erro na frente das do site.
  if (id && isAdultId(id)) {
    const own = all.filter((a) => claimsPrefix(a, resource, id));
    if (own.length) return own;
  }
  return all;
}

function url(addon, resource, type, id, extra) {
  let path = '/' + resource + '/' + encodeURIComponent(type) + '/' + encodeURIComponent(id);
  if (extra) {
    const parts = Object.keys(extra)
      .filter((k) => extra[k] !== undefined && extra[k] !== null && extra[k] !== '')
      .map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(extra[k]));
    if (parts.length) path += '/' + parts.join('&');
  }
  return addon.base + path + '.json' + addon.query;
}

// ---------- Conteúdo adulto (aba NSFW) ----------
// Addon adulto: o próprio manifest diz (behaviorHints.adult), o nome/descrição entrega, ou a
// pessoa marcou à mão em Ajustes. O conteúdo dele só aparece na aba NSFW.
const ADULT_RE = /porn|xxx|nsfw|hentai|onlyfans|\badult[oa]?s?\b|\b18\+|erotic|er[oó]tic|\bsex[oy]?\b|brazzers|xvideos|xhamster|redtube|youporn|spankbang|eporner|chaturbate/i;
// Categorias que só catálogo adulto tem: duas ou mais delas entregam o addon.
const ADULT_GENRES = /^(anal|blowjob|milf|creampie|cumshot|gangbang|threesome|squirt|deepthroat|handjob|big tits|big ass|bbw|pov|bdsm|fisting|hardcore|interracial|lesbian|masturbation|orgy|pornstar|stepmom|step mom|teen \(18\+\)|cuckold)$/i;

function adultGenres(m) {
  let n = 0;
  (m.catalogs || []).forEach((c) =>
    (c.extra || []).forEach((e) => {
      if (e.name === 'genre') array(e.options).forEach((o) => ADULT_GENRES.test(String(o).trim()) && n++);
    })
  );
  return n >= 2;
}

export function adultByManifest(addon) {
  const m = addon.manifest || {};
  if (m.behaviorHints && m.behaviorHints.adult) return true;
  // A descrição só conta com termos inequívocos: addons de anime citam "NSFW"/"hentai" como opção.
  return ADULT_RE.test([m.id, m.name].join(' ')) || /porn|xxx/i.test(m.description || '') || adultGenres(m);
}

export function isAdult(addon) {
  const s = store.settings();
  const id = addon.manifest && addon.manifest.id;
  if ((s.sfwAddons || []).indexOf(id) >= 0) return false;
  return (s.nsfwAddons || []).indexOf(id) >= 0 || adultByManifest(addon);
}

// Ordem na aba NSFW: Pornhub e XVideos (os do serviço da TV) primeiro, depois os outros na ordem da conta.
const ADULT_FIRST = ['seraflix.pornhub', 'seraflix.xvideos'];
export function adultAddons() {
  const rank = (a) => {
    const i = ADULT_FIRST.indexOf(a.manifest && a.manifest.id);
    return i < 0 ? ADULT_FIRST.length : i;
  };
  return adultState()
    .adults.map((a, i) => ({ a: a, i: i }))
    .sort((x, y) => rank(x.a) - rank(y.a) || x.i - y.i)
    .map((x) => x.a);
}

// Aba NSFW fica sempre disponível; só some se o perfil desativar em Ajustes. No navegador não
// existe: os addons adultos vêm do serviço da TV.
export function nsfwEnabled() {
  return HAS_TV_SERVICE && store.settings().nsfwTab !== false;
}

// Addons adultos e prefixos de id deles, calculados uma vez: isAdultId() roda por item de cada
// fileira, e refazer isso (ajustes lidos, regex por addon) pesava na TV. Refaz só quando muda a
// lista de addons (changed), os ajustes ou o perfil (store.epoch).
let adultMem = null;
function adultState() {
  const ep = store.epoch();
  if (!adultMem || adultMem.ep !== ep || adultMem.src !== addons) {
    const adults = (addons || []).filter(isAdult);
    // Prefixos dos adultos ("tt" do IMDb fica de fora: é de filme comum).
    const prefixes = TUBE_PREFIXES.slice();
    adults.forEach((a) => {
      const m = a.manifest;
      const lists = [m.idPrefixes || []].concat((m.resources || []).map((r) => (typeof r === 'object' && r.idPrefixes) || []));
      lists.forEach((l) => l.forEach((p) => p && p !== 'tt' && prefixes.indexOf(p) < 0 && prefixes.push(p)));
    });
    adultMem = { ep: ep, src: addons, adults: adults, prefixes: prefixes };
  }
  return adultMem;
}

// Prefixos de id dos addons adultos (com os do serviço da TV).
function adultPrefixes() {
  return adultState().prefixes;
}

// Ids abertos pela aba NSFW: cobre addon adulto sem idPrefixes (o id não diz de onde veio).
let adultIds = null;
function seenIds() {
  if (!adultIds) adultIds = store.get('nsfwIds', []) || [];
  return adultIds;
}

export function markAdult(id) {
  const list = seenIds();
  if (!id || list.indexOf(id) >= 0) return;
  list.push(id);
  if (list.length > 2000) list.splice(0, list.length - 2000);
  store.set('nsfwIds', list);
}

// Vídeo adulto que já foi aberto alguma vez (as fileiras de descoberta deixam de fora).
export function wasOpened(id) {
  return !!id && seenIds().indexOf(String(id)) >= 0;
}

// Item (biblioteca, continuar assistindo) que veio de um addon adulto.
export function isAdultId(id) {
  const s = String(id || '');
  return seenIds().indexOf(s) >= 0 || adultPrefixes().some((p) => s.indexOf(p) === 0);
}

// Catálogos de um addon adulto, separados em fileiras (sem extra obrigatório) e busca.
export function adultCatalogs(addon) {
  return (addon.manifest.catalogs || []).map((cat) => ({ addon: addon, catalog: cat }));
}

export function isBoardable(cat) {
  const extras = cat.extra || [];
  return !(extras.some((e) => e.isRequired) || (cat.extraRequired && cat.extraRequired.length));
}

export function supportsSearch(cat) {
  return (cat.extra || []).some((e) => e.name === 'search') || (cat.extraSupported || []).indexOf('search') >= 0;
}

// Gêneros/categorias que o catálogo aceita como filtro (extra "genre" com opções).
export function genreOptions(cat) {
  const g = (cat.extra || []).filter((e) => e.name === 'genre')[0];
  return (g && g.options) || cat.genres || [];
}

// Catálogos que aparecem na tela inicial (sem "extra" obrigatório), como no Stremio.
export function boardCatalogs() {
  const out = [];
  list().forEach((addon) => {
    if (isAdult(addon)) return;
    (addon.manifest.catalogs || []).forEach((cat) => {
      const extras = cat.extra || [];
      const required = extras.some((e) => e.isRequired) || (cat.extraRequired && cat.extraRequired.length);
      if (required) return;
      // Fora da tela inicial: canais (YouTube etc.), TV e filmes de domínio público.
      const label = (addon.manifest.name || '') + ' ' + (cat.name || '') + ' ' + (cat.id || '');
      if (cat.type === 'channel' || cat.type === 'tv' || /youtube|public ?domain/i.test(label)) return;
      out.push({ addon: addon, catalog: cat });
    });
  });
  return out;
}

export function searchCatalogs() {
  const out = [];
  list().forEach((addon) => {
    if (isAdult(addon)) return;
    (addon.manifest.catalogs || []).forEach((cat) => {
      const extras = cat.extra || [];
      const supports = extras.some((e) => e.name === 'search') || (cat.extraSupported || []).indexOf('search') >= 0;
      if (supports) out.push({ addon: addon, catalog: cat });
    });
  });
  return out;
}

export function catalogTitle(entry) {
  const typeName = { movie: t('Filmes'), series: t('Séries'), anime: t('Animes'), channel: t('Canais'), tv: 'TV' }[entry.catalog.type] || entry.catalog.type;
  const name = entry.catalog.name || entry.catalog.id;
  return name + ' · ' + typeName;
}

// extra: os extras do catálogo (skip, search, genre, sort...) entram na URL todos do mesmo jeito.
// opts.foreground: pedido da tela à vista, passa na frente da fila de catálogo (padrão: fundo).
export function fetchCatalog(entry, extra, opts) {
  // Timeout menor: addon lento não segura a fila de fileiras.
  // Busca: TTL curto e passa pela fila global (evita dezenas de scrapes juntos na TV).
  const u = url(entry.addon, 'catalog', entry.catalog.type, entry.catalog.id, extra);
  const isSearch = !!(extra && extra.search);
  const ttl = isSearch ? 3 * 60000 : 15 * 60000;
  const slot = { foreground: !!(opts && opts.foreground) };
  return catalogSlot(() => cachedJSON(u, ttl, { timeout: 12000, cat: 'catalogo' }), slot).then((r) => (r && r.metas) || []);
}

// Meta de um addon. Falha de rede tenta de novo uma vez; tempo esgotado e erro HTTP não se repetem.
function metaFrom(a, type, id) {
  const u = url(a, 'meta', type, id);
  const opts = { timeout: 8000, cat: 'meta' };
  return cachedJSON(u, 30 * 60000, opts).catch((e) => {
    if (!e || e.timeout || e.status >= 400) return Promise.reject(e);
    return new Promise((ok) => setTimeout(ok, 1200)).then(() => cachedJSON(u, 30 * 60000, opts));
  });
}

// Consulta todos os addons ao mesmo tempo. Vale o primeiro na ordem de instalação que tiver meta:
// não espera os de menor prioridade quando um de cima já respondeu.
export function fetchMeta(type, id) {
  const sources = withResource('meta', type, id);
  if (!sources.length) return Promise.reject(new Error(t('Nenhum addon fornece detalhes para {id}', { id: id })));
  return new Promise((resolve, reject) => {
    const got = []; // resultado de cada addon, pela posição na ordem de prioridade
    let next = 0; // primeiro da ordem ainda sem decisão
    let lastErr = null;
    // Mostra o motivo real (falha de rede, tempo esgotado...) em vez de um genérico.
    const decide = () => {
      while (next < sources.length && got[next]) {
        const g = got[next];
        if (g.meta) return resolve(g.meta);
        if (g.err && (!lastErr || g.err.status === 0)) lastErr = g.err;
        next++;
      }
      if (next >= sources.length) reject(lastErr || new Error(t('Detalhes não encontrados')));
    };
    sources.forEach((a, k) => {
      metaFrom(a, type, id).then(
        (r) => {
          got[k] = r && r.meta ? { meta: r.meta } : { none: true };
          decide();
        },
        (e) => {
          got[k] = { err: e };
          decide();
        }
      );
    });
  });
}

// Buscas de streams em voo ou recentes, por tipo|id: quem pede o mesmo título de novo (ex.: detalhes
// e player) reaproveita a busca em vez de refazer as chamadas. Guarda 60 s, e só se algum addon respondeu.
const streamJobs = new Map();
const STREAMS_KEEP_MS = 60000;

function emitStream(job, a, streams, err) {
  job.got.push({ a: a, streams: streams, err: err });
  if (!err) job.ok++;
  job.subs.forEach((fn) => {
    try {
      fn(a, streams, err);
    } catch (e) {
      log.warn('Fontes: erro na tela', e.message);
    }
  });
}

// Streams de todos os addons em paralelo; onAddon é chamado à medida que chegam (também para quem
// pede a mesma busca enquanto ela corre ou logo depois: recebe o que já chegou).
export function fetchStreams(type, id, onAddon) {
  const key = type + '|' + id;
  const hit = streamJobs.get(key);
  if (hit) {
    if (onAddon) {
      if (hit.pending) hit.subs.push(onAddon);
      const seen = hit.got.slice();
      Promise.resolve().then(() => seen.forEach((g) => onAddon(g.a, g.streams, g.err)));
    }
    return hit.p;
  }
  const sources = withResource('stream', type, id);
  const job = { pending: true, got: [], subs: onAddon ? [onAddon] : [], ok: 0 };
  const forget = (ms) => {
    const drop = () => {
      if (streamJobs.get(key) === job) streamJobs.delete(key);
    };
    if (ms) setTimeout(drop, ms);
    else drop();
  };
  job.p = Promise.all(
    sources.map((a) =>
      getJSON(url(a, 'stream', type, id), { timeout: 30000 })
        .then((r) => {
          const streams = ((r && r.streams) || []).map((s) => Object.assign({ addon: a.manifest.name || a.manifest.id }, s));
          emitStream(job, a, streams);
          return streams;
        })
        .catch((e) => {
          emitStream(job, a, [], e);
          return [];
        })
    )
  ).then((all) => {
    job.pending = false;
    job.subs = [];
    // Nenhum addon respondeu: não guarda, a próxima vez refaz a busca.
    forget(job.ok && !hasTemporaryTubeLinks(id) ? STREAMS_KEEP_MS : 0);
    return all.reduce((acc, x) => acc.concat(x), []);
  });
  streamJobs.set(key, job);
  return job.p;
}

// onAddon(lista) é chamado a cada addon que responde, para não esperar o mais lento.
export function fetchSubtitles(type, id, extra, onAddon) {
  const sources = withResource('subtitles', type, id);
  return Promise.all(
    sources.map((a) =>
      getJSON(url(a, 'subtitles', type, id, extra), { timeout: 15000 })
        .then((r) => ((r && r.subtitles) || []).map((s) => Object.assign({ addon: a.manifest.name }, s)))
        .catch(() => [])
        .then((list) => {
          if (onAddon) onAddon(list);
          return list;
        })
    )
  ).then((all) => all.reduce((acc, x) => acc.concat(x), []));
}
