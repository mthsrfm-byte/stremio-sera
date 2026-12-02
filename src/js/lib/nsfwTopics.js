// As coleções usam a busca dos addons já disponíveis na área adulta.
import { searchExtra } from './nsfwSearch.js';

export const topics = [
  { id: 'topic-jerking-off', label: 'Jerking Off', query: 'jerking off' },
  { id: 'topic-golden-shower', label: 'Golden Shower', query: 'golden shower' },
];

export function topicExtra(entry, topic, compilations) {
  const term = topic.query + (compilations ? ' compilation' : '');
  const extra = searchExtra(entry, term, 'gay');
  const sort = (entry.catalog.extra || []).find((e) => e.name === 'sort');
  const options = (sort && sort.options) || [];
  const popular = ['top-month', 'views', 'top', 'top-week', 'hot', 'rating'].find((s) => options.indexOf(s) >= 0);
  if (popular) extra.sort = popular;
  return extra;
}

function isCompilation(m) {
  const labels = [m.name, m.title].concat(m.genres || [], m.tags || []).join(' ').replace(/_/g, ' ');
  return /\b(?:compilations?|compilaç(?:ão|ões)|compilados?|compilaci(?:ón|ones)|compilacao|compilacoes)\b/i.test(labels);
}

// Intercala os rankings na ordem dos provedores, independentemente do tempo de resposta.
function mixRankings(lists, limit) {
  const out = [];
  const seen = Object.create(null);
  const depth = lists.reduce((max, list) => Math.max(max, list.length), 0);
  for (let i = 0; i < depth && out.length < limit; i++) {
    for (let j = 0; j < lists.length && out.length < limit; j++) {
      const m = lists[j][i];
      if (m && m.id && !seen[m.id]) {
        seen[m.id] = true;
        out.push(m);
      }
    }
  }
  return out;
}

export async function topicVideos(entries, topic, compilations, fetch, alive, limit) {
  // Sequencial por fileira: a tela já carrega duas fileiras em paralelo na TV.
  const lists = [];
  let error;
  for (const entry of entries) {
    if (!alive()) return [];
    try {
      const metas = await fetch(entry, topicExtra(entry, topic, compilations));
      lists.push(metas.filter((m) => m && (!compilations || isCompilation(m))).map((m) =>
        m.type ? m : Object.assign({}, m, { type: entry.catalog.type })
      ));
    } catch (err) {
      error = err;
    }
  }
  const videos = mixRankings(lists, limit);
  if (error && !videos.length) throw error;
  return videos;
}
