// Обновляет data/data.json: таблица РПЛ, матчи, состав Рубина (ESPN) и новости (RSS).
// Node 20+, без зависимостей. Запуск: node scripts/update-data.mjs
// Тест без сети: MOCK_DIR=папка_с_json node scripts/update-data.mjs
import { readFile, writeFile, mkdir } from "node:fs/promises";

const TEAM_ID = "3851";            // Rubin Kazan в ESPN
const LEAGUE = "rus.1";            // РПЛ в ESPN
const OUT = process.env.OUT || "data/data.json";
const MOCK = process.env.MOCK_DIR;
const ESPN = "https://site.api.espn.com/apis";
const NEWS_FEEDS = (process.env.NEWS_FEEDS ||
  "https://news.google.com/rss/search?q=%22%D0%A0%D1%83%D0%B1%D0%B8%D0%BD%22+%D0%9A%D0%B0%D0%B7%D0%B0%D0%BD%D1%8C+%D1%84%D1%83%D1%82%D0%B1%D0%BE%D0%BB&hl=ru&gl=RU&ceid=RU:ru"
).split(/\s+/).filter(Boolean);

// Русские названия клубов (ESPN отдаёт латиницей). Ключ: фрагмент английского названия.
const RU = {
  "rubin": "Рубин", "zenit": "Зенит", "spartak": "Спартак", "cska": "ЦСКА",
  "lokomotiv": "Локомотив", "krasnodar": "Краснодар", "dynamo makhachkala": "Динамо Мх",
  "dinamo makhachkala": "Динамо Мх", "dynamo moscow": "Динамо", "dinamo moscow": "Динамо",
  "rostov": "Ростов", "akhmat": "Ахмат", "krylia": "Крылья Советов", "orenburg": "Оренбург",
  "fakel": "Факел", "akron": "Акрон", "baltika": "Балтика", "rodina": "Родина",
  "pari": "Пари НН", "nizhny": "Пари НН", "sochi": "Сочи", "ural": "Урал", "khimki": "Химки",
  "torpedo": "Торпедо", "chernomorets": "Черноморец", "yenisey": "Енисей", "shinnik": "Шинник",
};
const ru = (name = "") => {
  const n = name.toLowerCase();
  const key = Object.keys(RU).sort((a, b) => b.length - a.length).find(k => n.includes(k));
  return key ? RU[key] : name;
};

async function get(url, key, type = "json") {
  if (MOCK) {
    const txt = await readFile(`${MOCK}/${key}.${type === "json" ? "json" : "xml"}`, "utf8");
    return type === "json" ? JSON.parse(txt) : txt;
  }
  const r = await fetch(url, {
    headers: { "user-agent": "Mozilla/5.0 (fan-site data updater)", accept: type === "json" ? "application/json" : "application/rss+xml, text/xml" },
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return type === "json" ? r.json() : r.text();
}

const stat = (e, n) => { const s = (e.stats || []).find(x => x.name === n); return s ? Number(s.value) : 0; };
const logo = t => t?.logos?.[0]?.href || t?.logo || "";

async function table() {
  const j = await get(`${ESPN}/v2/sports/soccer/${LEAGUE}/standings`, "standings");
  const node = j.children?.[0] || j;
  const entries = node.standings?.entries || [];
  if (!entries.length) throw new Error("standings: пусто");
  const rows = entries.map(e => ({
    rank: stat(e, "rank"), id: String(e.team.id), team: ru(e.team.displayName), logo: logo(e.team),
    p: stat(e, "gamesPlayed"), w: stat(e, "wins"), d: stat(e, "ties"), l: stat(e, "losses"),
    gf: stat(e, "pointsFor"), ga: stat(e, "pointsAgainst"), gd: stat(e, "pointDifferential"),
    pts: stat(e, "points"), note: e.note?.description || "",
  })).sort((a, b) => a.rank - b.rank || b.pts - a.pts);
  return { season: node.name || j.name || "", rows };
}

function toMatch(ev) {
  const c = ev.competitions?.[0] || {};
  const side = h => (c.competitors || []).find(x => x.homeAway === h) || {};
  const H = side("home"), A = side("away");
  const sc = x => (typeof x.score === "object" ? x.score?.displayValue ?? x.score?.value : x.score);
  const st = c.status?.type || ev.status?.type || {};
  const done = !!st.completed;
  let res = "";
  if (done) {
    const me = String(H.team?.id) === TEAM_ID ? H : A, op = me === H ? A : H;
    const a = Number(sc(me)), b = Number(sc(op));
    res = a > b ? "W" : a < b ? "L" : "D";
  }
  return {
    id: ev.id, date: ev.date, comp: ev.season?.displayName?.includes("Cup") ? "Кубок" : "РПЛ",
    home: ru(H.team?.displayName), away: ru(A.team?.displayName),
    homeLogo: logo(H.team), awayLogo: logo(A.team),
    score: done ? `${sc(H)}:${sc(A)}` : "", res, done,
    status: st.shortDetail || "", venue: c.venue?.fullName || "",
  };
}

async function matches() {
  const all = new Map();
  const add = evs => (evs || []).forEach(ev => all.set(ev.id, toMatch(ev)));
  const errs = [];
  // Сыгранные матчи сезона
  try { add((await get(`${ESPN}/site/v2/sports/soccer/${LEAGUE}/teams/${TEAM_ID}/schedule`, "schedule")).events); } catch (e) { errs.push(e.message); }
  // Будущие матчи: календарь лиги на полгода вперёд, фильтр по Рубину
  try {
    const d = new Date(), f = x => x.toISOString().slice(0, 10).replace(/-/g, "");
    const to = new Date(d.getTime() + 200 * 864e5);
    const sb = await get(`${ESPN}/site/v2/sports/soccer/${LEAGUE}/scoreboard?dates=${f(d)}-${f(to)}&limit=500`, "scoreboard");
    add((sb.events || []).filter(ev => ev.competitions?.[0]?.competitors?.some(c => String(c.team?.id) === TEAM_ID)));
  } catch (e) { errs.push(e.message); }
  if (!all.size) throw new Error("matches: " + errs.join("; "));
  const list = [...all.values()].sort((a, b) => a.date.localeCompare(b.date));
  return {
    results: list.filter(m => m.done).reverse(),
    upcoming: list.filter(m => !m.done && new Date(m.date) > Date.now() - 3 * 36e5),
  };
}

async function squad() {
  const j = await get(`${ESPN}/site/v2/sports/soccer/${LEAGUE}/teams/${TEAM_ID}/roster`, "roster");
  const groups = { gk: [], df: [], mf: [], fw: [] };
  const map = { G: "gk", D: "df", M: "mf", F: "fw" };
  for (const a of j.athletes || []) {
    const g = map[(a.position?.abbreviation || "")[0]] || "mf";
    groups[g].push({ name: a.displayName, num: a.jersey || "", age: a.age || "", country: a.citizenship || "", photo: a.headshot?.href || "" });
  }
  for (const g of Object.values(groups)) g.sort((a, b) => (+a.num || 99) - (+b.num || 99));
  if (!Object.values(groups).flat().length) throw new Error("roster: пусто");
  return groups;
}

const decode = s => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&amp;/g, "&").replace(/&lt;/g, "<")
  .replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/<[^>]+>/g, "").trim();
const tag = (x, t) => { const m = x.match(new RegExp(`<${t}[^>]*>([\\s\\S]*?)</${t}>`)); return m ? decode(m[1]) : ""; };

async function news() {
  const items = [];
  for (const [i, url] of NEWS_FEEDS.entries()) {
    const xml = await get(url, i ? `news${i}` : "news", "xml");
    for (const it of xml.split(/<item[\s>]/).slice(1)) {
      let title = tag(it, "title"), source = tag(it, "source");
      if (source && title.endsWith(" - " + source)) title = title.slice(0, -(source.length + 3));
      if (!source) { try { source = new URL(tag(it, "link")).hostname.replace(/^www\./, ""); } catch {} }
      const date = new Date(tag(it, "pubDate") || Date.now()).toISOString();
      items.push({ title, source, link: tag(it, "link"), date, transfer: /трансфер|контракт|аренд|переход|подписал/i.test(title) });
    }
  }
  const seen = new Set();
  const out = items.filter(n => n.title && !seen.has(n.title.toLowerCase()) && seen.add(n.title.toLowerCase()))
    .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 30);
  if (!out.length) throw new Error("news: пусто");
  return out;
}

// --- сборка: если источник упал, оставляем прошлые данные этого раздела
let prev = {};
try { prev = JSON.parse(await readFile(OUT, "utf8")); } catch {}
const data = { ...prev, errors: [] };
const run = async (name, fn, apply) => {
  try { apply(await fn()); } catch (e) { data.errors.push(`${name}: ${e.message}`); console.error("✗", name, e.message); }
};
await run("table", table, t => { data.table = t.rows; data.season = t.season; });
await run("matches", matches, m => { data.matches = m; });
await run("squad", squad, s => { data.squad = s; });
await run("news", news, n => { data.news = n; });

const res = data.matches?.results || [];
data.form = res.slice(0, 5).map(m => m.res);
data.next = data.matches?.upcoming?.[0] || null;
data.team = { id: TEAM_ID, name: "Рубин" };
data.sources = { stats: "ESPN", news: "RSS" };

// Записываем только при изменении данных, чтобы не плодить коммиты
const strip = o => JSON.stringify({ ...o, updated: 0, errors: 0 });
if (strip(prev) !== strip(data) || !prev.updated) data.updated = new Date().toISOString();
await mkdir(OUT.replace(/\/[^/]+$/, ""), { recursive: true });
await writeFile(OUT, JSON.stringify(data, null, 1));
console.log(`OK: таблица ${data.table?.length ?? 0}, матчей ${res.length}+${data.matches?.upcoming?.length ?? 0}, игроков ${Object.values(data.squad || {}).flat().length}, новостей ${data.news?.length ?? 0}, ошибок ${data.errors.length}`);
// Падаем только если не получилось вообще ничего
if (data.errors.length === 4) process.exit(1);
