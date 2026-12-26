// Обновляет data/data.json: таблица РПЛ, матчи, состав Рубина (ESPN) и новости (RSS).
// Node 20+, без зависимостей. Запуск: node scripts/update-data.mjs
// Тест без сети: MOCK_DIR=папка_с_json node scripts/update-data.mjs
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";

const TEAM_ID = "3851";            // Rubin Kazan в ESPN
const LEAGUE = "rus.1";            // РПЛ в ESPN
const OUT = process.env.OUT || "data/data.json";
const MOCK = process.env.MOCK_DIR;
const ESPN = "https://site.api.espn.com/apis";
const NEWS_FEEDS = (process.env.NEWS_FEEDS ||
  "https://news.google.com/rss/search?q=%22%D0%A0%D1%83%D0%B1%D0%B8%D0%BD%22+%D1%84%D1%83%D1%82%D0%B1%D0%BE%D0%BB+when%3A14d&hl=ru&gl=RU&ceid=RU:ru"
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
    headers: { "user-agent": "rubin-fan-site-bot/1.0 (static fan site updater)", accept: type === "json" ? "application/json" : "application/rss+xml, text/xml" },
    signal: AbortSignal.timeout(20000),
  });
  if (r.status === 429 && !get.retried) { get.retried = true; await new Promise(res => setTimeout(res, 10000)); try { return await get(url, key, type); } finally { get.retried = false; } }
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
  // Будущие матчи: тот же календарь команды с fixture=true
  try { add((await get(`${ESPN}/site/v2/sports/soccer/${LEAGUE}/teams/${TEAM_ID}/schedule?fixture=true`, "fixtures")).events); } catch (e) { errs.push(e.message); }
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
  const seen = new Set(), minDate = new Date(Date.now() - 30 * 864e5).toISOString();
  const junk = /^(результат|статистика|прогноз|ставк)|букмекер|коэффициент|рубин ялта|хоккей|волейбол/i;
  const out = items.filter(n => n.title && /рубин/i.test(n.title) && !junk.test(n.title) && n.date > minDate
      && !/[\u3040-\u30ff\u4e00-\u9fff]/.test(n.source + n.title) && !seen.has(n.title.toLowerCase()) && seen.add(n.title.toLowerCase()))
    .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 30);
  if (!out.length) throw new Error("news: пусто");
  return out;
}


// ---------- Википедия: Кубок России и фото/русские имена игроков ----------
const WIKI = "https://ru.wikipedia.org/w/api.php";
const CUP_PAGE = process.env.CUP_PAGE || cupPageName();
function cupPageName() { const d = new Date(), y = d.getUTCMonth() >= 6 ? d.getUTCFullYear() : d.getUTCFullYear() - 1; return `Кубок России по футболу ${y}/${y + 1}`; }
const wikitext = async (page, key) => (await get(`${WIKI}?action=parse&page=${encodeURIComponent(page)}&prop=wikitext&format=json&formatversion=2&redirects=1`, key)).parse.wikitext;
const unlink = s => (s || "").replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, "$1").replace(/\{\{[^}]*\}\}/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const MONTHS = ["января","февраля","марта","апреля","мая","июня","июля","августа","сентября","октября","ноября","декабря"];
const RU_CUP = { "Динамо (Москва)": "Динамо", "Динамо (Махачкала)": "Динамо Мх", "Крылья Советов (Самара)": "Крылья Советов" };
const cupTeam = t => { const n = unlink(t); return RU_CUP[n] || n.replace(/\s*\(.*\)$/, ""); };

async function cup() {
  const w = await wikitext(CUP_PAGE, "cup");
  const out = [];
  let section = "";
  for (const t of w.matchAll(/^=+\s*([^=\n]+?)\s*=+\s*$|\{\{Footballbox collapsible/gm)) {
    if (t[1]) { if (!/Путь|Календарь|Жеребь|Представ|Примеч|Ссылки/i.test(t[1])) section = t[1]; continue; }
    const box = w.slice(t.index, w.indexOf("\n}}", t.index) + 3), f = k => { const m = box.match(new RegExp(`\\|\\s*${k}\\s*=([^\\n]*)`)); return m ? m[1].trim() : ""; };
    const t1 = cupTeam(f("команда1")), t2 = cupTeam(f("команда2"));
    if (![t1, t2].includes("Рубин")) continue;
    const dm = unlink(f("дата")).match(/(\d{1,2})\s+([а-я]+)\s+(\d{4})/i); if (!dm) continue;
    const tm = (f("время").match(/(\d{1,2}):(\d{2})/) || [0, "12", "00"]);
    const mon = MONTHS.indexOf(dm[2].toLowerCase()) + 1; if (!mon) continue;
    const date = new Date(`${dm[3]}-${String(mon).padStart(2, "0")}-${dm[1].padStart(2, "0")}T${tm[1].padStart(2, "0")}:${tm[2]}:00+03:00`).toISOString();
    const raw = unlink(f("счёт")), sm = raw.match(/^(\d+)\s*[:–-]\s*(\d+)/), pen = raw.match(/пен[^\d]*(\d+)\s*[:–-]\s*(\d+)/i);
    const done = !!sm && new Date(date) < Date.now();
    let res = "";
    if (done) {
      let a = +sm[1], b = +sm[2]; if (a === b && pen) { a = +pen[1]; b = +pen[2]; }
      const me = t1 === "Рубин" ? a - b : b - a; res = me > 0 ? "W" : me < 0 ? "L" : "D";
    }
    out.push({ id: "cup-" + (unlink(f("id")) || date), date, comp: "Кубок", round: [section, unlink(f("раунд"))].filter(Boolean).join(", "),
      home: t1, away: t2, homeLogo: "", awayLogo: "", score: done ? `${sm[1]}:${sm[2]}${pen ? ` (пен. ${pen[1]}:${pen[2]})` : ""}` : "",
      res, done, status: "", venue: unlink(f("стадион")) });
  }
  if (!out.length) throw new Error("cup: матчей Рубина не найдено на странице " + CUP_PAGE);
  return out;
}

async function wikiSquad() {
  const w = await wikitext("Рубин (футбольный клуб)", "wikisquad");
  const a = w.indexOf("=== Основной состав"); if (a < 0) throw new Error("wikisquad: нет раздела");
  const e = w.indexOf("\n==", a + 25), sec = w.slice(a, e > 0 ? e : a + 10000);
  const pl = [...sec.matchAll(/\{\{игрок\|(\d+)\|[^|]*\|[^|]+\|\[\[([^|\]]+)\|?([^\]]*)\]\]/g)].map(m => ({ num: m[1], title: m[2], name: m[3] || m[2] }));
  if (!pl.length) throw new Error("wikisquad: пусто");
  const byTitle = {};
  for (let i = 0; i < pl.length; i += 40) {
    const q = await get(`${WIKI}?action=query&prop=pageimages&piprop=thumbnail|name&pithumbsize=320&pilicense=free&redirects=1&format=json&formatversion=2&titles=${encodeURIComponent(pl.slice(i, i + 40).map(p => p.title).join("|"))}`, "wikiimages");
    const redir = Object.fromEntries((q.query.redirects || []).map(r => [r.to, r.from]));
    for (const pg of q.query.pages || []) if (pg.thumbnail) byTitle[redir[pg.title] || pg.title] = { src: pg.thumbnail.source, file: pg.pageimage };
  }
  // автор и лицензия фото с Wikimedia Commons (для подписи)
  const files = Object.values(byTitle).map(x => "File:" + x.file);
  const meta = {};
  for (let i = 0; i < files.length; i += 40) {
    try {
      const q = await get(`https://commons.wikimedia.org/w/api.php?action=query&prop=imageinfo&iiprop=extmetadata&format=json&formatversion=2&titles=${encodeURIComponent(files.slice(i, i + 40).join("|"))}`, "commonsmeta");
      for (const pg of q.query.pages || []) { const m = pg.imageinfo?.[0]?.extmetadata || {}; meta[pg.title.replace(/^File:/, "").replace(/ /g, "_")] = { author: decode(m.Artist?.value || "").slice(0, 80), license: m.LicenseShortName?.value || "" }; }
    } catch {}
  }
  return pl.map(p => { const im = byTitle[p.title]; const m = im ? meta[im.file] || {} : {};
    return { num: p.num, ru: p.name, photo: im?.src || "", credit: im ? { file: im.file, author: m.author || "", license: m.license || "" } : null }; });
}

// Запасной поиск фото и русского имени через Wikidata (по английскому имени из ESPN + проверка года рождения)
async function wikidataFill(players) {
  const WD = "https://www.wikidata.org/w/api.php";
  // Кэш, чтобы не спрашивать Wikidata каждый прогон (перепроверка раз в 7 дней) и не ловить 429
  const cache = data.wdcache = data.wdcache || {};
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const apply = (p, c) => { if (!c) return; if (!p.ru && c.ru) p.ru = c.ru; if (!p.photo && c.photo) { p.photo = c.photo; p.credit = c.credit; } };
  const need = players.filter(p => !p.photo || !p.ru);
  const files = {};
  for (const p of need) {
    const c = cache[p.name];
    if (c && Date.now() - new Date(c.checked) < 7 * 864e5) { apply(p, c); continue; }
    try {
      await sleep(1500);
      const s = await get(`${WD}?action=wbsearchentities&search=${encodeURIComponent(p.name)}&language=en&type=item&limit=7&format=json`, "wdsearch");
      const ids = (s.search || []).filter(x => /football/i.test(x.description || "")).map(x => x.id);
      if (!ids.length) continue;
      const e = await get(`${WD}?action=wbgetentities&ids=${ids.join("|")}&props=claims|labels&languages=ru&format=json`, "wdentities");
      const byYear = Object.values(e.entities || {}).filter(x => {
        const y = +((x.claims?.P569?.[0]?.mainsnak?.datavalue?.value?.time || "").slice(1, 5));
        return !p.age || !y || Math.abs(new Date().getFullYear() - y - p.age) <= 1;
      });
      cache[p.name] = { checked: new Date().toISOString() };
      if (byYear.length !== 1) continue;           // не уверены, кто это, лучше без фото
      const x = byYear[0];
      if (!p.ru && x.labels?.ru?.value) {
        const l = x.labels.ru.value.replace(/\s*\(.*\)$/, "");
        const m = l.match(/^([^,]+),\s*(\S+)/);
        p.ru = m ? `${m[2]} ${m[1]}` : l.split(" ").length === 3 ? l.split(" ").filter((_, i) => i !== 1).join(" ") : l;
      }
      const img = x.claims?.P18?.[0]?.mainsnak?.datavalue?.value;
      if (p.ru) cache[p.name].ru = p.ru;
      if (!p.photo && img) files[img.replace(/ /g, "_")] = p;
    } catch (err) { console.error("wikidata:", p.name, err.message); }
  }
  const list = Object.keys(files);
  for (let i = 0; i < list.length; i += 40) {
    const q = await get(`https://commons.wikimedia.org/w/api.php?action=query&prop=imageinfo&iiprop=url|extmetadata&iiurlwidth=320&format=json&formatversion=2&titles=${encodeURIComponent(list.slice(i, i + 40).map(f => "File:" + f).join("|"))}`, "commonsthumbs");
    for (const pg of q.query?.pages || []) {
      const f = pg.title.replace(/^File:/, "").replace(/ /g, "_"), p = files[f], ii = pg.imageinfo?.[0];
      if (!p || !ii?.thumburl) continue;
      const m = ii.extmetadata || {};
      p.photo = ii.thumburl;
      p.credit = { file: f, author: decode(m.Artist?.value || "").slice(0, 80), license: m.LicenseShortName?.value || "" };
      if (cache[p.name]) Object.assign(cache[p.name], { photo: p.photo, credit: p.credit });
    }
  }
}

// ---------- Копии эмблем и фото на самом сайте ----------
// Внешние CDN (ESPN, Wikimedia) могут быть недоступны у посетителей, поэтому храним файлы в assets/.
// Скачиваем только то, чего ещё нет. Исходный адрес остаётся в *Src для запасного варианта.
async function mirror(url, dir, name) {
  if (!url || !/^https?:/.test(url) || MOCK) return url;
  const ext = (url.split("?")[0].match(/\.(png|jpe?g|svg|webp)$/i) || [, "png"])[1].toLowerCase();
  const rel = `assets/${dir}/${name}.${ext}`;
  if (existsSync(rel)) return rel;
  try {
    await new Promise(r => setTimeout(r, /wikimedia/.test(url) ? 1500 : 200));
    const r = await fetch(url, { headers: { "user-agent": "rubin-fan-site-bot/1.0 (static fan site updater)" }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(r.status);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length < 200) throw new Error("пустой файл");
    await mkdir(`assets/${dir}`, { recursive: true });
    await writeFile(rel, buf);
    return rel;
  } catch (e) { console.error("mirror:", url, e.message); return url; }
}
async function mirrorAll() {
  const logos = {};
  for (const r of data.table || []) { r.logoSrc = r.logoSrc || r.logo; r.logo = await mirror(r.logoSrc, "logos", r.id); logos[r.logoSrc] = r.logo; }
  const fix = m => { for (const k of ["homeLogo", "awayLogo"]) if (logos[m[k]]) m[k] = logos[m[k]]; };
  (data.matches?.results || []).forEach(fix); (data.matches?.upcoming || []).forEach(fix); (data.cup || []).forEach(fix);
  if (data.next) fix(data.next);
  for (const p of Object.values(data.squad || {}).flat()) {
    if (!p.photo || p.photo.startsWith("assets/")) continue;
    p.photoSrc = p.photo;
    p.photo = await mirror(p.photo, "players", createHash("md5").update(p.photo).digest("hex").slice(0, 12));
  }
  data.logoMap = Object.fromEntries((data.table || []).filter(r => r.logo.startsWith("assets/")).map(r => [r.id, r.logo]));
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
await run("cup", cup, c => { data.cup = c; });
await run("wikisquad", wikiSquad, ws => {
  const byNum = Object.fromEntries(ws.map(p => [p.num, p]));
  for (const g of Object.values(data.squad || {})) for (const p of g) {
    const w = byNum[p.num]; if (!w) continue;
    p.ru = w.ru; if (w.photo) { p.photo = w.photo; p.credit = w.credit; }
  }
});
// Ручные дополнения (data/photos.json) важнее автоматики
try {
  const man = JSON.parse(await readFile("data/photos.json", "utf8"));
  for (const p of Object.values(data.squad || {}).flat()) { const m = man[p.name]; if (!m) continue;
    if (m.ru) p.ru = m.ru; if (m.photo) { p.photo = m.photo; p.credit = m.credit || null; } }
} catch {}
await run("wikidata", () => wikidataFill(Object.values(data.squad || {}).flat()), () => {});
// Кубок вливаем в общий список матчей; эмблемы берём из таблицы РПЛ по названию
if (data.matches && data.cup) {
  const logoBy = Object.fromEntries((data.table || []).map(r => [r.team, r.logo]));
  data.cup = data.cup.map(m => ({ ...m, homeLogo: logoBy[m.home] || m.homeLogo || "", awayLogo: logoBy[m.away] || m.awayLogo || "" }));
  const cupM = data.cup;
  const noCup = l => (l || []).filter(m => m.comp !== "Кубок");
  data.matches.results = [...noCup(data.matches.results), ...cupM.filter(m => m.done)].sort((a, b) => b.date.localeCompare(a.date));
  data.matches.upcoming = [...noCup(data.matches.upcoming), ...cupM.filter(m => !m.done && new Date(m.date) > Date.now() - 3 * 36e5)].sort((a, b) => a.date.localeCompare(b.date));
}

await run("mirror", mirrorAll, () => {});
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
if (data.errors.length >= 4 && !data.table) process.exit(1);
