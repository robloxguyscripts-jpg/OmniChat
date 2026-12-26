'use strict';

// Reading the web for the model: two search engines, then the best pages.
const net = require('node:net');
const { isPrivate } = require('./webguard');

const decode = (text) => text
  .replace(/&#x([0-9a-f]+);/gi, (_m, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Number(n)))
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
// A tag may hold ">" inside a quoted value, which must not end it early.
const TAG = /<[a-z!/?](?:"[^"]*"|'[^']*'|[^'">])*>/gi;
const plain = (html) => decode(html
  .replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, ' ')
  .replace(/<\/(p|div|li|h\d|tr)>|<br\s*\/?>/gi, '\n')
  .replace(TAG, ' '))
  .replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();

// A page must not be able to send the model to this computer or its network.
function publicUrl(value) {
  const url = new URL(value);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const local = /(^|\.)(localhost|local)$/.test(host) || !/[.:]/.test(host) || (net.isIP(host) && isPrivate(host));
  if (!/^https?:$/.test(url.protocol) || local) throw new Error('Only public http and https addresses can be read.');
  return url.href;
}

// Many sites answer 403 to anything that does not look like a browser.
const SYSTEM = { win32: 'Windows NT 10.0; Win64; x64', darwin: 'Macintosh; Intel Mac OS X 10_15_7' }[process.platform] || 'X11; Linux x86_64';
const BROWSER = {
  'User-Agent': `Mozilla/5.0 (${SYSTEM}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${(process.versions.chrome || '140').split('.')[0]}.0.0.0 Safari/537.36`,
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5',
  'Accept-Language': 'en-US,en;q=0.9'
};

async function get(fetcher, url, ms = 20000) {
  const response = await fetcher(url, { signal: AbortSignal.timeout(ms), headers: BROWSER }).catch((error) => {
    throw /BLOCKED_BY_CLIENT/.test(error.message) ? new Error('Only public http and https addresses can be read.') : error;
  });
  if ([401, 402, 403, 429, 451].includes(response.status)) {
    throw new Error(`This site refuses automated readers (HTTP ${response.status}). Use another source from the search results.`);
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (response.url) publicUrl(response.url);
  const type = response.headers?.get('content-type') || '';
  if (type && !/text|html|xml|json/i.test(type)) throw new Error(`That address is a file (${type.split(';')[0]}), not a page.`);
  return response.text();
}

// The article itself, without menus, footers and side columns.
function article(html) {
  const title = plain(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] || '');
  const body = html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|noscript|svg|nav|footer|aside|form)\b[\s\S]*?<\/\1>/gi, ' ');
  const longest = (tag) => [...body.matchAll(new RegExp(`<${tag}\\b[\\s\\S]*?</${tag}>`, 'gi'))].map((m) => plain(m[0])).sort((a, b) => b.length - a.length)[0] || '';
  const main = [longest('article'), longest('main')].find((text) => text.length > 500) || plain(body);
  return title ? `${title}\n\n${main}` : main;
}

function duckduckgo(html) {
  return [...html.matchAll(/class="result__a" href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g)]
    .filter(([, href]) => !/y\.js\?|ad_provider/.test(href))
    .map(([, href, title, snippet]) => {
      const target = /[?&]uddg=([^&"]+)/.exec(href)?.[1];
      return { title: plain(title), url: target ? decodeURIComponent(target) : decode(href), snippet: plain(snippet) };
    });
}

function bing(xml) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, item]) => {
    const tag = (name) => plain(decode(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(item)?.[1] || ''));
    return { title: tag('title'), url: tag('link'), snippet: tag('description') };
  });
}

// Words that say what a query is about, for judging results and passages.
const COMMON = new Set('the and for are was were what when where which who whom how why does did with from that this these those about into than then your you can will would should latest current most recent today now won'.split(' '));
const keywords = (query) => [...new Set(query.toLowerCase().split(/[^\p{L}\p{N}.]+/u).filter((w) => w.length > 2 && !COMMON.has(w)))];
const matches = (text, words) => { const low = text.toLowerCase(); return words.filter((w) => low.includes(w)).length; };

// The paragraphs that answer the query, in their order, not just the page's top.
function passages(text, words, room) {
  if (text.length <= room) return text;
  const parts = text.split('\n').filter((p) => p.length > 30).map((p, at) => ({ p: p.slice(0, 700), at, score: matches(p, words) + (/\d/.test(p) ? 0.5 : 0) }));
  if (!parts.length) return text.slice(0, room);
  const picked = [parts[0]];
  let used = parts[0].p.length;
  for (const part of parts.slice(1).sort((a, b) => b.score - a.score || a.at - b.at)) {
    if (used + part.p.length > room) continue;
    picked.push(part);
    used += part.p.length;
  }
  return picked.sort((a, b) => a.at - b.at).map((part) => part.p).join('\n');
}

const published = (html) => (/(?:article:(?:modified|published)_time|"date(?:Modified|Published)"|itemprop="date(?:Modified|Published)")[^>]{0,40}?(20\d\d-\d\d-\d\d)/i.exec(html)
  || /<time[^>]+datetime="(20\d\d-\d\d-\d\d)/i.exec(html))?.[1];

// Without a language and region the engines guess, and often badly.
function region() {
  const [language, country] = Intl.DateTimeFormat().resolvedOptions().locale.split('-');
  return { language: language || 'en', country: /^[A-Z]{2}$/.test(country || '') ? country : 'US' };
}

// Enough is enough: three good pages, or whatever arrived shortly after the
// first one did. A slow site does not hold up the answer, and after `most`
// the answer is made from what there is.
function gather(tasks, enough, grace, most) {
  return new Promise((resolve) => {
    const got = [];
    let left = tasks.length;
    let timer;
    const last = setTimeout(() => done(), most);
    const done = () => {
      clearTimeout(timer);
      clearTimeout(last);
      resolve(got.slice().sort((a, b) => a.rank - b.rank).map((g) => g.value));
    };
    if (!left) done();
    tasks.forEach((task, rank) => task.then((value) => {
      if (!value) return;
      got.push({ rank, value });
      timer ||= setTimeout(done, grace);
    }, () => {}).finally(() => {
      left -= 1;
      if (got.length >= enough || !left) done();
    }));
  });
}

// No search key is needed. Two engines are asked at once, and the best pages
// are opened so the answer comes from the articles, not only their snippets.
async function search(fetcher, query) {
  if (!query.trim()) throw new Error('web_search needs "query".');
  const { language, country } = region();
  const words = keywords(query);
  // A result sharing next to nothing with the query is noise.
  const fits = (hit) => matches(`${hit.title} ${hit.snippet} ${hit.url}`, words) >= Math.ceil(words.length / 2);
  let all = await searchEngines(fetcher, query, language, country);
  // A question phrased as a sentence can lead an engine astray; its key words rarely do.
  if (all.filter(fits).length < 3 && words.length > 1) all = [...await searchEngines(fetcher, words.join(' '), language, country).catch(() => []), ...all];
  const seen = new Set();
  all = all.filter((hit) => {
    const key = hit.url.replace(/^https?:\/\/(www\.)?|\/$/g, '');
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const close = all.filter(fits);
  const hits = (close.length ? close : all).slice(0, 7);
  if (!hits.length) throw new Error('The search returned nothing. Try again with other words.');
  const read = (await gather(hits.slice(0, 5).map(async (hit) => {
    const html = await get(fetcher, publicUrl(hit.url), 3500);
    const text = article(html);
    return text.length > 400 && { hit, text, date: published(html) };
  }), 3, 500, 2500)).slice(0, 3);
  const articles = read.map(({ hit, text, date }) => `ARTICLE from ${hit.url}${date ? ` (dated ${date})` : ''}\n${passages(text, words, 1700)}`);
  const list = hits.map((hit, i) => `${i + 1}. ${hit.title}\n${hit.url}\n${hit.snippet.slice(0, 160)}`);
  return [`Searched on ${new Date().toISOString().slice(0, 10)}. Trust the newest dated source, and say so if sources disagree.`, ...articles, 'RESULTS', ...list].join('\n\n');
}

async function searchEngines(fetcher, query, language, country) {
  const q = encodeURIComponent(query);
  // Once one engine has answered, the other gets a moment and no more.
  const lists = [[], []];
  const engines = [
    get(fetcher, `https://html.duckduckgo.com/html/?q=${q}&kl=${country.toLowerCase()}-${language}`, 7000).then(duckduckgo),
    get(fetcher, `https://www.bing.com/search?format=rss&q=${q}&setlang=${language}-${country}&cc=${country}&mkt=${language}-${country}`, 7000).then(bing)
  ];
  await new Promise((resolve) => {
    let left = engines.length;
    let timer;
    const done = () => { clearTimeout(timer); resolve(); };
    engines.forEach((engine, at) => engine.then((hits) => {
      lists[at] = hits.slice(0, 8);
      if (hits.length) timer ||= setTimeout(done, 600);
    }, () => {}).finally(() => { left -= 1; if (!left) done(); }));
  });
  // Taken in turns, so neither engine's best results are pushed out.
  return Array.from({ length: 8 }, (_, i) => lists.map((list) => list[i])).flat().filter((hit) => hit && /^https?:/.test(hit.url));
}

module.exports = { publicUrl, get, article, search };
