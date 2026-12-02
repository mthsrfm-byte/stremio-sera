// Os provedores também devolvem recomendações no resultado de busca. Só entra na
// coleção o que o título, as tags ou o slug do próprio vídeo identificam pelo tema.
import { isTubeAddon, searchExtra } from './nsfwSearch.js';

export const topics = [
  { id: 'topic-jerking-off', label: 'Jerking Off', query: 'jerking off', alias: 'masturbation',
    match: /\b(?:(?:jerk|jack)(?:ing|ed|s)?\s*off|masturb\w*|wank(?:s|er|ing)?|punheta\w*|stroking)\b/i },
  { id: 'topic-golden-shower', label: 'Golden Shower', query: 'golden shower', alias: 'watersports',
    match: /\b(?:golden showers?|water\s*sports?|piss(?:es|ed|ers?|ing|play)?|pee(?:ing| play)?|urina(?:te|ting|tion)?|chuva dourada|banho dourado)\b/i },
];

export function topicExtra(entry, topic, compilations, alternate) {
  const term = (alternate ? topic.alias : topic.query) + (compilations ? ' compilation' : '');
  const extra = searchExtra(entry, term, 'gay');
  const sort = (entry.catalog.extra || []).find((e) => e.name === 'sort');
  const options = (sort && sort.options) || [];
  const order = alternate ? ['views', 'top'] : ['top-month', 'views', 'top', 'top-week', 'hot', 'rating'];
  const popular = order.find((s) => options.indexOf(s) >= 0);
  if (popular) extra.sort = popular;
  return extra;
}

function matches(m, entry, topic, compilations) {
  const slug = /^xv:\/video[\w.-]+\/(.+)/i.exec(m.id);
  const labels = [m.name, m.title, slug && slug[1]].concat(m.genres || [], m.tags || [])
    .join(' ').replace(/[_-]+/g, ' ');
  const gayCatalog = isTubeAddon(entry.addon) || /\bgay\b/i.test([entry.catalog.name, entry.catalog.id].join(' ').replace(/[_-]/g, ' '));
  if (!gayCatalog && !/\b(?:gay|twinks?|bara|hombres gay)\b/i.test(labels)) return false;
  return topic.match.test(labels) && (!compilations ||
    /\b(?:compilations?|compilaç(?:ão|ões)|compilados?|compilaci(?:ón|ones)|compilacao|compilacoes|comp|montage)\b/i.test(labels));
}

// A grade e a fileira usam o mesmo leitor. O skip conta todos os itens recebidos,
// inclusive recomendações descartadas. Se vier pouco, tenta o sinônimo sem a janela mensal.
export function topicReader(entry, topic, compilations, fetch, alive, limit, hasSource) {
  const queries = [false, true].map((alt) => ({ extra: topicExtra(entry, topic, compilations, alt), skip: 0 }));
  const seen = new Set();
  const supportsSkip = (entry.catalog.extra || []).some((e) => e.name === 'skip') ||
    (entry.catalog.extraSupported || []).indexOf('skip') >= 0;
  return async function load() {
    const out = [];
    let error;
    const failed = [];
    // No máximo duas páginas por termo para preencher uma leva da grade.
    for (let n = 0; n < 4 && queries.length && out.length < limit && alive(); n++) {
      const q = queries.shift();
      try {
        const metas = await fetch(entry, Object.assign({}, q.extra, q.skip ? { skip: q.skip } : {}));
        if (!alive()) return [];
        let fresh = false;
        metas.forEach((m) => {
          if (!m || !m.id || seen.has(m.id)) return;
          seen.add(m.id);
          fresh = true;
          const type = m.type || entry.catalog.type;
          if (matches(m, entry, topic, compilations) && hasSource(type, m.id)) {
            out.push(m.type ? m : Object.assign({}, m, { type }));
          }
        });
        if (supportsSkip && fresh) {
          q.skip += metas.length;
          queries.push(q);
        }
      } catch (err) {
        failed.push(q);
        error = err;
      }
    }
    queries.push(...failed);
    if (!out.length && error) throw error;
    return out;
  };
}

// Preserva a ordem de cada site e intercala sites na fileira de compilações.
export async function topicVideos(entries, topic, compilations, fetch, alive, limit, hasSource) {
  let error;
  const lists = await Promise.all(entries.map((entry) =>
    topicReader(entry, topic, compilations, fetch, alive, limit, hasSource)().catch((err) => {
      error = err;
      return [];
    })
  ));
  const out = [];
  const seen = new Set();
  const depth = lists.reduce((max, list) => Math.max(max, list.length), 0);
  for (let i = 0; i < depth && out.length < limit; i++) {
    for (const list of lists) {
      const m = list[i];
      if (m && !seen.has(m.id)) {
        seen.add(m.id);
        out.push(m);
        if (out.length === limit) break;
      }
    }
  }
  if (!out.length && error) throw error;
  return out;
}
