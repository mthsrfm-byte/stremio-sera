// Lê o texto de uma fonte (nome/título do addon, ex.: Torrentio) e tira o que importa:
// resolução, HDR, Dolby Vision, áudio dublado/original, seeders e tamanho. Também escolhe a
// fonte do "Smart Choice".
import * as server from '../api/server.js';
import * as store from './store.js';
import { IS_FIRETV } from './platform.js';

const FLAG_RE = /\uD83C[\uDDE6-\uDDFF]\uD83C[\uDDE6-\uDDFF]/g;
const BR = '🇧🇷';
const PT = '🇵🇹';
// Emojis e símbolos que os addons usam como ícones (👤 💾 ⚙️ ...), fora do título limpo.
const ICONS_RE = /[☀-➿️]|\uD83C[\uDC00-\uDFFF]|\uD83D[\uDC00-\uDFFF]|\uD83E[\uDD00-\uDFFF]/g;

function textOf(s) {
  return (s.name || '') + '\n' + (s.title || s.description || '') + '\n' + ((s.behaviorHints && s.behaviorHints.filename) || '');
}

export function resolution(text) {
  if (/2160p|\b4k\b|\buhd\b/i.test(text)) return '4K';
  if (/1080p|\bfhd\b|\b1080\b/i.test(text)) return '1080p';
  if (/720p|\bhd\b/i.test(text)) return '720p';
  if (/480p|\bsd\b|dvdrip|\bcam\b|\bts\b/i.test(text)) return 'SD';
  return '';
}

// Dublado: bandeira do Brasil ou de Portugal (o Torrentio marca assim áudio em português; a de
// Portugal quase sempre é a mesma dublagem) ou as palavras dos lançamentos brasileiros.
// Também vale português no meio de uma lista de idiomas do áudio ("Multi Audio Es+Fr+Pt+En",
// "[POR-ENG]", "Jpn/Por"), comum nos lançamentos de anime.
const LANG = '(?:pt|por|ptbr|pt-br|eng?|es|spa|fr|fre|jpn?|ja|ita?|ger|de|rus?|lat|kor|chi|hin)';
const PT_IN_LIST = new RegExp('(?:^|[^a-z])(?:pt-?br|por|pt)(?=[+/|,&-]' + LANG + '(?![a-z]))|(?:^|[^a-z])' + LANG + '[+/|,&-](?:pt-?br|por|pt)(?![a-z])', 'i');
function dubbed(text, flags) {
  if (flags.indexOf(BR) >= 0 || flags.indexOf(PT) >= 0) return true;
  if (/dublad[oa]|\bdub(?:lagem)?[ ._-]?(?:pt|br)\b|\bpt[ ._-]?br\b|\bnacional\b|portugu[eê]s|brazilian|\bdual\b[^\n]*\b(?:pt|br|por)\b|\b(?:pt|br|por)\b[^\n]*\bdual\b/i.test(text)) return true;
  return PT_IN_LIST.test(text);
}

// Dublado em qualquer língua (anime com áudio em inglês além do japonês): "Dubbed", "Dual Audio",
// "Multi Audio". No anime, é melhor que só japonês quando não há dublagem em português.
function anyDubbed(text) {
  return /\bdub(?:bed|s)?\b|dual[ ._-]?(?:audio|áudio)|mult[iy][ ._-]?(?:audio|áudio)|\beng?[ ._-]?dub\b/i.test(text);
}

function audioCodec(text) {
  if (/\btrue[ ._-]?hd/i.test(text)) return 'truehd';
  if (/\bdts/i.test(text)) return 'dts';
  if (/\b(?:e[ ._-]?ac[ ._-]?3|ddp|dd\+|dolby[ ._-]+digital[ ._-]+plus)/i.test(text)) return 'eac3';
  if (/\bac[ ._-]?3\b|\bdd(?:\b|[1-7][ .]?[01]\b)|\bdolby[ ._-]+digital\b/i.test(text)) return 'ac3';
  if (/\baac\b/i.test(text)) return 'aac';
  return /\batmos\b/i.test(text) ? 'atmos' : '';
}

export function parse(s) {
  if (s.__info) return s.__info;
  const text = textOf(s);
  const flags = text.match(FLAG_RE) || [];
  const dub = dubbed(text, flags);
  const others = flags.filter((f) => f !== BR && f !== PT);
  const seedM = text.match(/👤\s*(\d+)/) || text.match(/\bseed(?:er)?s?\b[:\s]*(\d+)/i) || text.match(/\bS:\s*(\d+)/);
  const sizeM = text.match(/(\d+(?:[.,]\d+)?)\s*(GB|MB|GiB|MiB)\b/i);
  const name = String(s.name || s.addon || '');
  const titleLine = String(s.title || s.description || '').split('\n')[0];
  const info = {
    res: resolution(text),
    dv: /dolby.?vision|\bdovi\b|\bdv\b/i.test(text),
    hdr: /hdr/i.test(text),
    remux: /remux/i.test(text),
    dub: dub,
    anyDub: dub || anyDubbed(text),
    // Original junto: "dual"/"multi", ou outras línguas além do português na lista de bandeiras.
    original: !dub || /\bdual\b|\bmulti\b|dual.?[aá]udio/i.test(text) || others.length > 0,
    seeders: seedM ? parseInt(seedM[1], 10) : null,
    sizeMb: sizeM ? parseFloat(sizeM[1].replace(',', '.')) * (/^g/i.test(sizeM[2]) ? 1024 : 1) : 0,
    // Debrid com o arquivo em cache ([RD+], [AD+]...) abre na hora, sem depender de seeders.
    cached: /\[[A-Z]{2,3}\+\]|\b(?:RD|AD|PM|TB|ED|OC)\+|\binstant\b|⚡/i.test(name),
    // Fonte de debrid ([RD+], [RD download], [AD]...). Sem o "+" ainda não está no debrid: abrir só
    // manda baixar, e o vídeo não toca na hora.
    debrid: /\[(?:RD|AD|PM|DL|DLX|TB|ED|OC)[+\] ⚡]|\b(?:RD|AD|PM|TB|ED|OC)\+|\breal.?debrid\b/i.test(name),
    rd: /\[RD[+\] ⚡]|\bRD\+|\breal.?debrid\b/i.test(name),
    // Codec de vídeo e áudio e o contêiner, pelo nome do arquivo (o Fire TV toca uns melhor que outros).
    codec: /\bav1\b/i.test(text) ? 'av1' : /[xh][ .]?265|\bhevc\b/i.test(text) ? 'hevc' : /[xh][ .]?264|\bavc\b/i.test(text) ? 'h264' : '',
    tenBit: /10[ .-]?bit/i.test(text),
    audio: audioCodec(text),
    mp4: /\.mp4\b|\bmp4\b/i.test(text),
    addon: name.split('\n')[0].replace(/\[[A-Z]{2,3}\+?\]/g, '').trim(),
    file: titleLine.replace(ICONS_RE, '').replace(FLAG_RE, '').replace(/\s{2,}/g, ' ').trim(),
  };
  try {
    Object.defineProperty(s, '__info', { value: info, enumerable: false });
  } catch (e) {
    /* objeto congelado: só não guarda */
  }
  return info;
}

export function sizeText(mb) {
  if (!mb) return '';
  return mb >= 1024 ? (mb / 1024).toFixed(mb >= 10240 ? 0 : 1) + ' GB' : Math.round(mb) + ' MB';
}

// Intensidade do sinal (1 a 4 barras) pelo número de seeders.
export function signal(seeders) {
  if (seeders === null || seeders === undefined) return 4;
  if (seeders >= 100) return 4;
  if (seeders >= 20) return 3;
  if (seeders >= 5) return 2;
  return 1;
}

export function signalSvg(level) {
  let bars = '';
  for (let i = 0; i < 4; i++) {
    const hgt = 5 + i * 4;
    bars += '<rect x="' + i * 6 + '" y="' + (20 - hgt) + '" width="4" height="' + hgt + '" rx="1.2" class="' + (i < level ? 'on' : 'off') + '"/>';
  }
  return '<svg class="sig" width="22" height="20" viewBox="0 0 22 20">' + bars + '</svg>';
}

// ---------- Fonte da última vez ----------
// Ao parar no meio e continuar depois, o Smart Choice tenta a mesma fonte (mesmo torrent/arquivo).
// A chave não usa a URL (links de debrid trocam a cada pedido): torrent pelo hash + arquivo,
// o resto pelo addon + nome + primeira linha do título.
export function streamKey(s) {
  if (!s) return '';
  if (s.infoHash) return 'h:' + String(s.infoHash).toLowerCase() + ':' + (s.fileIdx === undefined || s.fileIdx === null ? '' : s.fileIdx);
  return 'n:' + (s.addon || '') + '|' + String(s.name || '').replace(/\s+/g, ' ') + '|' + String(s.title || s.description || '').split('\n')[0];
}

const LAST_KEY = 'lastStream';
export function rememberStream(videoId, s) {
  const key = streamKey(s);
  if (!videoId || !key) return;
  const all = store.get(LAST_KEY, {}) || {};
  all[videoId] = { key: key, at: Date.now() };
  // Guarda só os 300 mais recentes.
  const ids = Object.keys(all).sort((a, b) => all[b].at - all[a].at);
  ids.slice(300).forEach((id) => delete all[id]);
  store.set(LAST_KEY, all);
}

// Gosto da série: a fonte que tocou por último nela (o pacote de episódios e se era dublada). O
// próximo episódio, ou o mesmo anime aberto outro dia, sai na mesma linha, sem ter que trocar na mão.
const SERIES_KEY = 'seriesStream';
export function rememberSeries(metaId, s) {
  if (!metaId || !s) return;
  const i = parse(s);
  const all = store.get(SERIES_KEY, {}) || {};
  all[metaId] = { hash: s.infoHash ? String(s.infoHash).toLowerCase() : '', dub: i.dub, anyDub: i.anyDub, at: Date.now() };
  const ids = Object.keys(all).sort((a, b) => all[b].at - all[a].at);
  ids.slice(150).forEach((id) => delete all[id]);
  store.set(SERIES_KEY, all);
}

export function seriesTaste(metaId) {
  return (store.get(SERIES_KEY, {}) || {})[metaId] || null;
}

// Anime: id do Kitsu/MAL/AniList ou gênero Anime/Animação japonesa.
export function isAnime(meta) {
  if (!meta) return false;
  if (/^(kitsu|mal|anilist|anidb):/.test(String(meta.id || ''))) return true;
  const g = (meta.genres || meta.genre || []).join ? (meta.genres || meta.genre || []).join(' ') : String(meta.genres || '');
  if (/\banime\b/i.test(g)) return true;
  return /animation|anima[çc][aã]o/i.test(g) && /japan|jap[aã]o/i.test(String(meta.country || '') + ' ' + String(meta.language || ''));
}

// Opções do Smart Choice para um título (anime? o que já foi escolhido nesta série?).
export function pickOptions(meta, isSeries) {
  return { anime: isAnime(meta), like: isSeries && meta ? seriesTaste(meta.id) : null };
}

export function rememberedStream(videoId, list) {
  const last = (store.get(LAST_KEY, {}) || {})[videoId];
  if (!last) return null;
  return (list || []).find((s) => streamKey(s) === last.key && !(IS_FIRETV && fireAudioRisk(s))) || null;
}

export function canPlay(s, serverOk) {
  return server.isPlayableType(s) && (!server.needsServer(s) || serverOk || server.viaDebrid(s));
}

const MIN_SEEDERS = 15;

// "Boa": 1080p ou 4K, com sinal suficiente ou em cache no debrid. Link direto sem informação
// (sites de anime, scrapers) não conta: muitos não tocam na TV.
export function good(info) {
  const res = info.res === '4K' || info.res === '1080p';
  const healthy = info.cached || (info.seeders !== null && info.seeders >= MIN_SEEDERS);
  return res && healthy;
}

// ---------- Banda para debrid ----------
// Debrid entrega o arquivo inteiro na taxa dele: um 4K REMUX (60–100 Mbps) trava no Wi-Fi da TV
// mesmo com o link perfeito. O app guarda quanto a TV aguenta (começa em 30 Mbps) e aprende:
// travou com debrid → baixa para abaixo da taxa daquele arquivo; tocou 10 min liso → sobe até ela.
const BUDGET_KEY = 'debridMbps';
const BUDGET_DEFAULT = 30;
const BUDGET_MIN = 8;
const BUDGET_MAX = 150;

export function debridBudget() {
  const v = store.get(BUDGET_KEY, null);
  return typeof v === 'number' && v >= BUDGET_MIN ? v : BUDGET_DEFAULT;
}

// ok=false: travou tocando a mbps; ok=true: tocou liso a mbps. Retorna a banda nova.
export function learnDebrid(mbps, ok) {
  if (!mbps) return debridBudget();
  const cur = debridBudget();
  const next = ok ? Math.min(BUDGET_MAX, Math.max(cur, Math.round(mbps * 1.1))) : Math.max(BUDGET_MIN, Math.min(cur, Math.round(mbps * 0.75)));
  if (next !== cur) store.set(BUDGET_KEY, next);
  return next;
}

// Duração em minutos pelo "runtime" do meta ("1h 52min", "112 min"); sem ele, um padrão.
export function minutesOf(meta, series) {
  const r = String((meta && meta.runtime) || '');
  const hM = r.match(/(\d+)\s*h/i);
  const mM = r.match(/(\d+)\s*m/i);
  const mins = (hM ? parseInt(hM[1], 10) * 60 : 0) + (mM ? parseInt(mM[1], 10) : 0);
  return mins || (series ? 45 : 110);
}

// Taxa média do arquivo (tamanho ÷ duração), em Mbps. 0 quando o tamanho não veio.
export function fileMbps(info, minutes) {
  if (!info.sizeMb || !minutes) return 0;
  return Math.round((info.sizeMb * 8) / (minutes * 60));
}

// Smart Choice: ordena as fontes e fica com a primeira. A ordem:
//   1) debrid em cache ([RD+]) dublado (português), da melhor qualidade para a pior;
//   2) debrid em cache sem dublagem, da melhor qualidade (4K primeiro) para a pior;
//   (nos dois, primeiro os arquivos que cabem na banda da TV; os mais pesados vêm depois)
//   3) torrent/direto bom e dublado;  4) torrent/direto bom;  5) o resto que não for debrid;
//   6) debrid ainda baixando (fora do cache).
// Dolby Vision fica por último dentro de cada grupo: as TVs Samsung não têm DV, e o arquivo DV
// sem a camada HDR10 (perfil 5, comum em WEB-DL) nem abre. Retorna { stream, ideal } ou null.
const RES_SCORE = { '4K': 4, '1080p': 3, '720p': 2, SD: 1 };

// Anime: dublado em outra língua (inglês) fica entre o dublado em português e o só japonês.
function group(i, o) {
  const dub = i.dub ? 0 : o && o.anime && i.anyDub ? 0.5 : 1;
  if (i.cached) return dub;
  if (i.debrid) return 5;
  if (good(i)) return 2 + dub;
  return 4;
}

// opts.anime: é anime (dublagem em qualquer língua conta). opts.like: o que foi escolhido antes nesta
// série ({ hash, dub, anyDub }): o mesmo pacote de episódios vem primeiro, depois o mesmo áudio.
function likeScore(s, i, like) {
  if (!like) return 0;
  if (like.hash && s.infoHash && String(s.infoHash).toLowerCase() === like.hash) return 3;
  if (like.dub && i.dub) return 2;
  if (like.anyDub && i.anyDub) return 1;
  return 0;
}

// minutes: duração do vídeo, para estimar a taxa dos arquivos de debrid (sem ela, não filtra por banda).
export function rank(list, minutes, opts) {
  const po = opts || {};
  const budget = debridBudget();
  const heavy = (i) => !!minutes && i.cached && fileMbps(i, minutes) > budget;
  return list
    .map((s, idx) => ({ s: s, i: parse(s), idx: idx }))
    .sort((a, b) => {
      const g = group(a.i, po) - group(b.i, po);
      if (g) return g;
      const lk = likeScore(b.s, b.i, po.like) - likeScore(a.s, a.i, po.like);
      if (lk) return lk;
      if (a.i.dv !== b.i.dv) return a.i.dv ? 1 : -1;
      const hv = (heavy(a.i) ? 1 : 0) - (heavy(b.i) ? 1 : 0);
      if (hv) return hv;
      // Pesados entre si: o mais leve primeiro (o que tem mais chance de não travar).
      if (heavy(a.i)) return fileMbps(a.i, minutes) - fileMbps(b.i, minutes);
      const r = (RES_SCORE[b.i.res] || 0) - (RES_SCORE[a.i.res] || 0);
      if (r) return r;
      // Mesma resolução: dublado + original primeiro; no torrent, mais seeders.
      const o = (b.i.dub && b.i.original ? 1 : 0) - (a.i.dub && a.i.original ? 1 : 0);
      if (o) return o;
      if (!a.i.cached) {
        const sd = (b.i.seeders || 0) - (a.i.seeders || 0);
        if (sd) return sd;
      }
      return a.idx - b.idx;
    })
    .map((x) => x.s);
}

export function smartPick(list, serverOk, minutes, opts) {
  const playable = list.filter((s) => canPlay(s, serverOk));
  if (!playable.length) return null;
  if (IS_FIRETV) return firePick(playable, minutes);
  const hit = rank(playable, minutes, opts)[0];
  const info = parse(hit);
  return { stream: hit, ideal: info.dub && info.original && good(info) };
}

// ---------- Smart Choice do Fire TV Stick ----------
// O Fire TV Stick HD sai em 1080p e toca pelo <video> do WebView (Chromium do Android): 4K e
// remux só pesam (mais download, mais chance de travar no Wi-Fi) sem ganho na tela; H.264 com
// áudio AAC é o que abre em qualquer um; HEVC costuma ir, AV1 e DTS/TrueHD não.
// Nota de 0 (não toca) para cima: quanto maior, mais chance de tocar liso e bonito.
function baseScore(info) {
  let n = 100;
  n += { '1080p': 40, '720p': 25, SD: 0, '4K': -60 }[info.res] || 10; // sem resolução: meio-termo
  if (info.remux) n -= 50;
  if (info.dv) n -= 80;
  else if (info.hdr) n -= 15; // HDR em tela SDR fica lavado
  n += { h264: 15, hevc: info.tenBit ? -10 : 0, av1: -60 }[info.codec] || 0;
  n += { aac: 10, ac3: 0, eac3: -5, dts: -45, truehd: -60 }[info.audio] || 0;
  if (info.mp4) n += 5;
  // Arquivo enorme é bitrate alto: trava no Wi-Fi do stick. 1080p bom cabe em uns 2 a 8 GB.
  if (info.sizeMb > 20480) n -= 40;
  else if (info.sizeMb > 10240) n -= 20;
  return n;
}

// Toca liso no stick: até 1080p, sem DV/remux/AV1 e sem áudio que o Chromium não decodifica.
function fits(info) {
  return info.res !== '4K' && !info.dv && !info.remux && info.codec !== 'av1' && !riskyFireAudio(info);
}

// O suporte a Dolby varia no WebView do Fire OS. Os nomes dos arquivos são só indícios:
// fontes sem codec declarado continuam elegíveis e as marcadas ficam como último recurso.
function riskyFireAudio(info) {
  return ['ac3', 'eac3', 'dts', 'truehd', 'atmos'].indexOf(info.audio) >= 0;
}

export function fireAudioRisk(stream) {
  return riskyFireAudio(parse(stream));
}

// Torrent pelo stremio-service do PC: a TV baixa enquanto toca, então semente e tamanho pesam.
function seedScore(info) {
  if (info.seeders === null) return 0;
  return Math.min(60, Math.round(Math.log(info.seeders + 1) * 12));
}

function best(list, score) {
  let hit = null;
  let top = -Infinity;
  for (let i = 0; i < list.length; i++) {
    const n = score(parse(list[i]));
    if (n > top) {
      top = n;
      hit = list[i];
    }
  }
  return hit;
}

// Camadas (a primeira que tiver fonte vence; dentro dela, a de maior nota):
// Com debrid (a conta tem a chave do Real-Debrid nos addons, então as fontes vêm marcadas):
//   1) RD em cache, dublado e que toca liso;  2) qualquer debrid em cache, dublado e liso;
//   3) RD em cache que toca liso (sem dublagem);  4) debrid em cache liso;  5) debrid em cache.
// Sem debrid com áudio compatível: o vídeo vem por torrent no PC ou por link direto.
//   6) torrent dublado, liso e bem semeado;  7) torrent liso e bem semeado;  8) link direto dublado e liso;
//   9) link direto liso;  10) torrent liso com pouca semente;  11) o que sobrar (menos debrid baixando).
function firePick(playable, minutes) {
  const cached = (i) => i.debrid && i.cached;
  const lowerRisk = playable.filter((s) => !fireAudioRisk(s));
  if (lowerRisk.some((s) => fits(parse(s)))) playable = lowerRisk;
  // Banda que o stick aguenta com debrid (aprendida pelo player, como na TV): arquivo acima dela
  // perde pontos, para um mais leve ganhar quando existir.
  const budget = debridBudget();
  const heavy = (i) => !!minutes && i.cached && fileMbps(i, minutes) > budget;
  const fireScore = (i) => baseScore(i) - (heavy(i) ? 35 : 0);
  const torrent = (s) => !!s.infoHash && !parse(s).debrid;
  const direct = (s) => !s.infoHash && !parse(s).debrid;
  const seeded = (i) => i.seeders === null || i.seeders >= MIN_SEEDERS;
  const torrentScore = (i) => fireScore(i) + seedScore(i) - (i.sizeMb > 6144 ? 20 : 0);
  const tiers = [
    [(s, i) => cached(i) && i.rd && i.dub && fits(i), fireScore],
    [(s, i) => cached(i) && i.dub && fits(i), fireScore],
    [(s, i) => cached(i) && i.rd && fits(i), fireScore],
    [(s, i) => cached(i) && fits(i), fireScore],
    [(s, i) => cached(i) && !i.dv, fireScore],
    [(s, i) => torrent(s) && i.dub && fits(i) && seeded(i), torrentScore],
    [(s, i) => torrent(s) && fits(i) && seeded(i), torrentScore],
    [(s, i) => direct(s) && i.dub && fits(i) && !!i.res, fireScore],
    [(s, i) => direct(s) && fits(i) && !!i.res, fireScore],
    [(s, i) => torrent(s) && fits(i), torrentScore],
    [(s, i) => !(i.debrid && !i.cached), (i) => baseScore(i) + seedScore(i)],
    [() => true, fireScore],
  ];
  for (let t = 0; t < tiers.length; t++) {
    const pool = playable.filter((s) => tiers[t][0](s, parse(s)));
    if (pool.length) {
      const hit = best(pool, tiers[t][1]);
      const info = parse(hit);
      return { stream: hit, ideal: info.dub && fits(info) && (cached(info) || good(info)) };
    }
  }
  return null;
}

export function summary(info) {
  return [info.res, info.dv ? 'Dolby Vision' : info.hdr ? 'HDR' : '', info.dub ? (info.original ? 'Original + Dublado' : 'Dublado') : info.anyDub ? 'Áudio duplo' : '', info.seeders !== null ? info.seeders + ' seeders' : '']
    .filter(Boolean)
    .join(' · ');
}
