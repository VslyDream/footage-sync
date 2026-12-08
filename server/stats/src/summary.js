// Owner summary built from stored snapshots. Pure functions only.
import { COUNTER_KEYS, addDays, dayNumber } from "./validate.js";

export const DAILY_TABLE_DAYS = 30;

function bump(map, key, n = 1) {
  map[key] = (map[key] || 0) + n;
}

function avg(total, count) {
  return count > 0 ? Math.round(total / count) : null;
}

function sortDesc(map) {
  return Object.entries(map)
    .sort((a, b) => b[1] - a[1] || compareVersionsDesc(a[0], b[0]))
    .map(([key, count]) => ({ key, count }));
}

function compareVersionsDesc(a, b) {
  const pa = a.split(/[.-]/), pb = b.split(/[.-]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = Number(pa[i] ?? -1), y = Number(pb[i] ?? -1);
    if (Number.isFinite(x) && Number.isFinite(y) && x !== y) return y - x;
    if (pa[i] !== pb[i]) return String(pb[i] ?? "").localeCompare(String(pa[i] ?? ""));
  }
  return 0;
}

/**
 * @param {object} input
 * @param {string} input.today  UTC "YYYY-MM-DD"
 * @param {{installId:string, firstDay:string, lastDay:string, payload:object}[]} input.installs
 *        one entry per installation with its latest snapshot
 * @param {{day:string, active:number}[]} input.daily  installations that sent a snapshot, per day
 * @param {{day:string, count:number}[]} input.newByDay installations first seen, per day
 * @param {number} [input.days] number of days in the daily table
 */
export function buildSummary({ today, installs, daily = [], newByDay = [], days = DAILY_TABLE_DAYS }) {
  const todayN = dayNumber(today);
  const sums = Object.fromEntries(COUNTER_KEYS.map((k) => [k, 0]));
  const timing = { scanCount: 0, scanMsTotal: 0, syncCount: 0, syncMsTotal: 0 };
  const errors = {}, warnings = {}, errorsInstalls = {}, warningsInstalls = {};
  const byPlugin = {}, byPremiere = {}, byOs = {};
  const byPlugin30 = {}, byPremiere30 = {}, byOs30 = {};
  const settings = { linksTotal: 0, timelineOn: 0, autoOn: 0 };
  let total = 0, active7 = 0, active30 = 0;

  for (const row of installs) {
    const p = row.payload;
    if (!p || typeof p !== "object") continue;
    total++;
    const age = todayN - dayNumber(row.lastDay);
    const is7 = age <= 6, is30 = age <= 29;
    if (is7) active7++;
    if (is30) active30++;

    for (const k of COUNTER_KEYS) sums[k] += p.counters[k];
    for (const k of Object.keys(timing)) timing[k] += p.timing[k];
    for (const [k, n] of Object.entries(p.counters.errors)) { bump(errors, k, n); if (n > 0) bump(errorsInstalls, k); }
    for (const [k, n] of Object.entries(p.counters.warnings)) { bump(warnings, k, n); if (n > 0) bump(warningsInstalls, k); }

    bump(byPlugin, p.plugin); bump(byPremiere, p.premiere); bump(byOs, p.os);
    if (is30) { bump(byPlugin30, p.plugin); bump(byPremiere30, p.premiere); bump(byOs30, p.os); }

    settings.linksTotal += p.settings.links;
    if (p.settings.timeline) settings.timelineOn++;
    if (p.settings.auto) settings.autoOn++;
  }

  const breakdown = (all, last30) =>
    sortDesc(all).map(({ key, count }) => ({ key, total: count, active30: last30[key] || 0 }));
  const kinds = (sum, inst) => sortDesc(sum).map(({ key, count }) => ({ key, count, installs: inst[key] || 0 }));

  const activeMap = Object.fromEntries(daily.map((r) => [r.day, r.active]));
  const newMap = Object.fromEntries(newByDay.map((r) => [r.day, r.count]));
  const table = [];
  for (let i = 0; i < days; i++) {
    const day = addDays(today, -i);
    table.push({ day, active: activeMap[day] || 0, new: newMap[day] || 0 });
  }

  return {
    generatedFor: today,
    installs: { total, active7, active30 },
    counters: sums,
    timing: {
      ...timing,
      scanMsAvg: avg(timing.scanMsTotal, timing.scanCount),
      syncMsAvg: avg(timing.syncMsTotal, timing.syncCount),
    },
    settings: {
      linksAvg: total ? Math.round((settings.linksTotal / total) * 10) / 10 : null,
      timelineOn: settings.timelineOn,
      autoOn: settings.autoOn,
    },
    versions: {
      plugin: breakdown(byPlugin, byPlugin30),
      premiere: breakdown(byPremiere, byPremiere30),
      os: breakdown(byOs, byOs30),
    },
    errors: kinds(errors, errorsInstalls),
    warnings: kinds(warnings, warningsInstalls),
    daily: table,
  };
}

const COUNTER_LABELS = {
  syncManual: "Sync вручную",
  syncAuto: "Sync автоматически",
  filesVideo: "Импортировано видео",
  filesAudio: "Импортировано аудио",
  filesOther: "Импортировано других файлов",
  timelineClips: "Клипов на таймлайн",
  markersAdded: "Маркеров из TXT",
  fragmentedSeen: "Встречено fragmented MP4",
  fragmentedImportOriginal: "fragmented: импорт оригинала",
  fragmentedSkipped: "fragmented: пропущено",
  scanTimeouts: "Таймаутов скана",
};

export function escapeHtml(v) {
  return String(v).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
}

function fmt(n) {
  if (n === null || n === undefined) return "—";
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

function fmtMs(ms) {
  if (ms === null) return "—";
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} с` : `${ms} мс`;
}

function table(head, rows) {
  const th = head.map((h, i) => `<th${i ? ' class="n"' : ""}>${escapeHtml(h)}</th>`).join("");
  const body = rows.length
    ? rows.map((r) => `<tr>${r.map((c, i) => `<td${i ? ' class="n"' : ""}>${escapeHtml(c)}</td>`).join("")}</tr>`).join("")
    : `<tr><td colspan="${head.length}" class="empty">нет данных</td></tr>`;
  return `<table><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table>`;
}

/** Renders the summary as a self-contained HTML page (no scripts, no external resources). */
export function renderSummaryHtml(s) {
  const tiles = [
    ["Установок всего", s.installs.total],
    ["Активных за 7 дней", s.installs.active7],
    ["Активных за 30 дней", s.installs.active30],
    ["Среднее время скана", fmtMs(s.timing.scanMsAvg)],
    ["Среднее время Sync", fmtMs(s.timing.syncMsAvg)],
  ].map(([l, v]) => `<div class="tile"><div class="v">${escapeHtml(typeof v === "number" ? fmt(v) : v)}</div><div class="l">${escapeHtml(l)}</div></div>`).join("");

  const counters = table(["Счётчик", "Сумма"], Object.keys(COUNTER_LABELS).map((k) => [COUNTER_LABELS[k], fmt(s.counters[k])]));
  const timingRows = [
    ["Сканов", fmt(s.timing.scanCount)], ["Время сканов всего", fmtMs(s.timing.scanMsTotal)],
    ["Sync с замером времени", fmt(s.timing.syncCount)], ["Время Sync всего", fmtMs(s.timing.syncMsTotal)],
  ];
  const settings = table(["Настройка", "Значение"], [
    ["Связей в среднем", s.settings.linksAvg === null ? "—" : String(s.settings.linksAvg)],
    ["Таймлайн включён", fmt(s.settings.timelineOn)],
    ["Автоматический режим", fmt(s.settings.autoOn)],
  ]);
  const ver = (title, rows) => `<h3>${escapeHtml(title)}</h3>` +
    table(["Версия", "Всего", "Активных 30 дн."], rows.map((r) => [r.key, fmt(r.total), fmt(r.active30)]));
  const kinds = (rows) => table(["Вид", "Сколько раз", "У скольких установок"], rows.map((r) => [r.key, fmt(r.count), fmt(r.installs)]));
  const daily = table(["День (UTC)", "Прислали снимок", "Новых установок"], s.daily.map((r) => [r.day, fmt(r.active), fmt(r.new)]));

  return `<!doctype html>
<html lang="ru"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Footage Sync stats</title>
<style>
:root{--bg:#fff;--fg:#1d1d1f;--muted:#6e6e73;--line:#e3e3e8;--tile:#f5f5f7}
@media (prefers-color-scheme:dark){:root{--bg:#161618;--fg:#f2f2f4;--muted:#a1a1a6;--line:#2c2c30;--tile:#202024}}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:960px;margin:0 auto;padding:24px 16px 48px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:17px;margin:32px 0 8px}h3{font-size:15px;margin:16px 0 6px;color:var(--muted)}
.sub{color:var(--muted);margin:0 0 16px}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.tile{background:var(--tile);border-radius:10px;padding:12px 14px}.tile .v{font-size:24px;font-weight:600}.tile .l{color:var(--muted);font-size:13px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:0 24px}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{text-align:left;padding:5px 6px;border-bottom:1px solid var(--line)}th{color:var(--muted);font-weight:500;font-size:13px}
.n{text-align:right}.empty{color:var(--muted);text-align:center}
</style></head><body><main>
<h1>Footage Sync — статистика</h1>
<p class="sub">По последним снимкам установок. Сводка на ${escapeHtml(s.generatedFor)} (UTC).</p>
<div class="tiles">${tiles}</div>
<div class="grid"><section><h2>Счётчики</h2>${counters}</section>
<section><h2>Время</h2>${table(["Замер", "Значение"], timingRows)}<h2>Настройки</h2>${settings}</section></div>
<h2>Версии</h2><div class="grid"><section>${ver("Плагин", s.versions.plugin)}</section><section>${ver("Premiere", s.versions.premiere)}</section><section>${ver("ОС", s.versions.os)}</section></div>
<div class="grid"><section><h2>Ошибки</h2>${kinds(s.errors)}</section><section><h2>Предупреждения</h2>${kinds(s.warnings)}</section></div>
<h2>По дням</h2>${daily}
</main></body></html>`;
}
