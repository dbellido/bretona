// Pestaña Tiempo: previsión de AEMET (por horas y por días) para el municipio de casa,
// con avisos de lluvia, viento, tormenta y nieve, y un aviso en la pantalla principal si va a llover.
import { ctx, $, esc, toast, failed, houseRef, ymd, addDays, fmtDayLong, fmtDay, callScript, CLAVE_MSG, LS } from "./core.js";

let data = null, fetchedAt = 0, status = "", errorMsg = "", timer = null;
const CACHE = "bretona.tiempo";
const DEFAULTS = { place: "Calle Cobre 5", mun: "28079", munName: "Madrid" };
const cfg = () => ({ ...DEFAULTS, ...(ctx.house?.weather || {}) });
const RAIN_PROB = 40;  // % a partir del cual avisamos de posible lluvia
const GUST = 40, GUST_STRONG = 70; // km/h

document.body.insertAdjacentHTML("beforeend", `
<dialog id="dlg-weather" class="sheet">
  <form method="dialog" id="wx-form">
    <h2>Ubicación</h2>
    <label class="field"><span>Nombre que se muestra</span><input id="wx-place" maxlength="60" placeholder="Calle Cobre 5"></label>
    <p class="muted small-print">AEMET da la previsión por municipio. Ahora: <b id="wx-mun-now"></b>.</p>
    <div class="row">
      <label class="field"><span>Buscar municipio</span><input id="wx-q" maxlength="40" placeholder="Madrid, Getafe, Leganés…"></label>
      <button class="btn ghost" type="button" id="wx-search">Buscar</button>
    </div>
    <ul class="wx-results" id="wx-results"></ul>
    <div class="sheet-actions">
      <span class="spacer"></span>
      <button class="btn ghost" value="cancel" formnovalidate>Cancelar</button>
      <button class="btn" value="save">Guardar</button>
    </div>
  </form>
</dialog>`);

export function start() {
  stop();
  try { const c = JSON.parse(LS.get(CACHE) || "null"); if (c && c.mun === cfg().mun) { data = c.data; fetchedAt = c.at; } } catch {}
  setTimeout(() => refresh(), 2500);
  timer = setInterval(() => refresh(), 30 * 60000);
  banner();
}
export function stop() { clearInterval(timer); timer = null; }
export function onShow() { render(); refresh(); }
export function onHouse() { if (data && LS.get(CACHE) && JSON.parse(LS.get(CACHE)).mun !== cfg().mun) { data = null; fetchedAt = 0; refresh(true); } render(); banner(); }
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && ctx.hid) refresh(); });

async function refresh(force = false) {
  if (!ctx.house?.calendarFeed || status === "loading") { render(); banner(); return; }
  if (!force && data && Date.now() - fetchedAt < 30 * 60000) { render(); banner(); return; }
  status = "loading"; render();
  try {
    const d = await callScript({ tipo: "tiempo", mun: cfg().mun });
    if (d.error) throw new Error(d.error);
    if (!d.horaria) throw new Error("viejo");
    data = d; fetchedAt = Date.now(); status = ""; errorMsg = "";
    LS.set(CACHE, JSON.stringify({ mun: cfg().mun, at: fetchedAt, data }));
  } catch (e) {
    console.error(e);
    status = "error";
    errorMsg = e.message === "clave" ? CLAVE_MSG
      : e.message === "viejo" ? "Actualiza el programa de Google para la pestaña Tiempo (te lo explica Claude)."
      : /clave de AEMET/.test(e.message) ? "Falta poner la clave de AEMET en el programa de Google."
      : !navigator.onLine ? "Sin conexión: se muestra la última previsión guardada."
      : "No se ha podido leer la previsión de AEMET" + (e.message ? ` (${e.message})` : "") + ".";
  }
  render(); banner();
}

/* ---------- Leer la previsión de AEMET ---------- */
const num = (v) => { if (v === "Ip") return 0.05; const n = parseFloat(String(v ?? "").replace(",", ".")); return isFinite(n) ? n : null; };
const hh = (p) => String(p ?? "").slice(0, 2);
// ¿Está la hora h dentro del periodo "0713" (de 7 a 13)? Los periodos pueden cruzar la medianoche ("1901").
function inPeriod(h, p) {
  const s = String(p || ""); if (s.length < 4) return false;
  const a = Number(s.slice(0, 2)), b = Number(s.slice(2, 4)), x = Number(h);
  return a < b ? x >= a && x < b : x >= a || x < b;
}
function parseHours(pred) {
  const out = [];
  for (const dia of pred?.dia || []) {
    const date = String(dia.fecha || "").slice(0, 10);
    const at = (arr, h) => (arr || []).find((e) => hh(e.periodo) === h);
    const period = (arr, h) => (arr || []).find((e) => inPeriod(h, e.periodo));
    const wind = {}, gust = {};
    for (const e of dia.vientoAndRachaMax || []) {
      if (Array.isArray(e.velocidad)) wind[hh(e.periodo)] = { v: num(e.velocidad[0]), dir: (e.direccion || [])[0] || "" };
      else if (e.value != null) gust[hh(e.periodo)] = num(e.value);
    }
    for (const t of dia.temperatura || []) {
      const h = hh(t.periodo);
      const sky = at(dia.estadoCielo, h);
      out.push({
        date, h: Number(h), when: `${date}T${h}`, temp: num(t.value),
        sky: sky?.descripcion || "", code: String(sky?.value || ""),
        rain: num(at(dia.precipitacion, h)?.value) || 0, trace: at(dia.precipitacion, h)?.value === "Ip",
        prob: num(period(dia.probPrecipitacion, h)?.value), storm: num(period(dia.probTormenta, h)?.value),
        snow: num(at(dia.nieve, h)?.value) || 0, wind: wind[h]?.v ?? null, dir: wind[h]?.dir || "", gust: gust[h] ?? null,
      });
    }
  }
  return out.sort((a, b) => a.when.localeCompare(b.when));
}
function parseDays(pred) {
  return (pred?.dia || []).map((d) => {
    const pp = d.probPrecipitacion || [];
    const whole = pp.find((e) => e.periodo === "00-24") || pp.find((e) => !e.periodo) || pp[0];
    const sky = (d.estadoCielo || []).find((e) => e.periodo === "12-24" && e.descripcion) || (d.estadoCielo || []).find((e) => e.descripcion) || {};
    const gusts = (d.rachaMax || []).map((e) => num(e.value)).filter((v) => v != null);
    return {
      date: String(d.fecha || "").slice(0, 10), max: num(d.temperatura?.maxima), min: num(d.temperatura?.minima),
      prob: num(whole?.value), sky: sky.descripcion || "", code: String(sky.value || ""), gust: gusts.length ? Math.max(...gusts) : null,
      probMorning: num(pp.find((e) => e.periodo === "00-12")?.value), probAfternoon: num(pp.find((e) => e.periodo === "12-24")?.value),
    };
  });
}
const icon = (code) => {
  const c = Number(String(code).replace(/\D/g, ""));
  if ([51, 52, 53, 54, 61, 62, 63, 64].includes(c)) return "⛈️";
  if ((c >= 33 && c <= 36) || (c >= 71 && c <= 74)) return "❄️";
  if ((c >= 23 && c <= 26) || (c >= 43 && c <= 46)) return "🌧️";
  if (c >= 81 && c <= 83) return "🌫️";
  if (c === 11) return /n/.test(String(code)) ? "🌙" : "☀️";
  if (c === 12 || c === 17) return "🌤️";
  if (c === 13) return "⛅";
  if (c >= 14 && c <= 16) return "☁️";
  return "";
};
const fmtMm = (v) => (v < 0.1 ? "<0,1" : v.toLocaleString("es-ES", { maximumFractionDigits: 1 }));
const hLabel = (h) => `${h}h`;

// Tramos de lluvia: horas seguidas con lluvia prevista (≥ 0,1 mm, o inapreciable con probabilidad alta).
function rainSpans(hours) {
  const wet = (x) => x.rain >= 0.1 || (x.trace && (x.prob ?? 0) >= RAIN_PROB);
  const spans = [];
  for (const x of hours) {
    const last = spans[spans.length - 1];
    if (wet(x)) {
      if (last && last.date === x.date && last.to === x.h) { last.to = x.h + 1; last.mm += x.rain; last.prob = Math.max(last.prob, x.prob ?? 0); }
      else spans.push({ date: x.date, from: x.h, to: x.h + 1, mm: x.rain, prob: x.prob ?? 0 });
    }
  }
  return spans;
}
// Resumen y avisos de hoy y mañana (desde la hora actual).
function analysis() {
  if (!data) return null;
  const nowKey = `${ymd()}T${String(new Date().getHours()).padStart(2, "0")}`;
  const hours = parseHours(data.horaria).filter((x) => x.when >= nowKey);
  const days = parseDays(data.diaria);
  const today = ymd(), tomorrow = addDays(today, 1);
  const forDay = (d) => {
    const hs = hours.filter((x) => x.date === d);
    const spans = rainSpans(hs);
    const maxProb = Math.max(0, ...hs.map((x) => x.prob ?? 0), ...(hs.length ? [] : [days.find((x) => x.date === d)?.prob ?? 0]));
    const gust = Math.max(0, ...hs.map((x) => x.gust ?? 0));
    const gustAt = hs.find((x) => x.gust === gust && gust > 0);
    const storm = Math.max(0, ...hs.map((x) => x.storm ?? 0));
    const snow = hs.some((x) => x.snow > 0);
    return { d, hs, spans, mm: spans.reduce((s, x) => s + x.mm, 0), maxProb, gust, gustAt, storm, snow };
  };
  const t = forDay(today), m = forDay(tomorrow);
  const alerts = [];
  for (const x of [t, m]) {
    const label = x.d === today ? "Hoy" : "Mañana";
    if (x.spans.length) alerts.push({ kind: "rain", day: label, text: `${label}: lluvia ${x.spans.map((s) => `de ${s.from} a ${s.to} h`).join(" y ")} · unos ${fmtMm(x.mm)} mm · probabilidad hasta ${Math.round(x.maxProb)} %` });
    else if (x.maxProb >= RAIN_PROB) alerts.push({ kind: "rain", day: label, text: `${label}: probabilidad de lluvia del ${Math.round(x.maxProb)} %${periodText(x.hs)}` });
    if (x.gust >= GUST) alerts.push({ kind: x.gust >= GUST_STRONG ? "wind-strong" : "wind", day: label, text: `${label}: ${x.gust >= GUST_STRONG ? "viento muy fuerte" : "viento fuerte"}, rachas de hasta ${Math.round(x.gust)} km/h${x.gustAt ? ` hacia las ${x.gustAt.h} h` : ""}` });
    if (x.storm >= 30) alerts.push({ kind: "storm", day: label, text: `${label}: posibles tormentas (${Math.round(x.storm)} %)` });
    if (x.snow) alerts.push({ kind: "snow", day: label, text: `${label}: puede nevar` });
  }
  return { hours, days, today: t, tomorrow: m, alerts };
}
// "por la tarde" según en qué horas está la probabilidad más alta.
function periodText(hs) {
  const top = hs.filter((x) => (x.prob ?? 0) >= RAIN_PROB).map((x) => x.h);
  if (!top.length) return "";
  const a = Math.min(...top), b = Math.max(...top) + 1;
  return ` entre las ${a} y las ${b} h`;
}

/* ---------- Aviso en la pantalla principal ---------- */
export function banner() {
  const el = $("weather-banner"); if (!el) return;
  const a = analysis();
  const rain = a?.alerts.filter((x) => x.kind === "rain") || [];
  const wind = a?.alerts.filter((x) => x.kind === "wind-strong" || x.kind === "storm") || [];
  const list = [...rain, ...wind].slice(0, 3);
  el.hidden = !list.length;
  el.innerHTML = list.length ? `<a href="#tiempo" class="wx-banner">
      <span class="wx-b-ico" aria-hidden="true">${rain.length ? "☔" : "💨"}</span>
      <span class="wx-b-text">${list.map((x) => `<span>${esc(x.text)}</span>`).join("")}</span>
      <span class="wx-b-go" aria-hidden="true">›</span></a>` : "";
}

/* ---------- Pintar la pestaña ---------- */
function render() {
  const root = $("view-tiempo");
  if (!root || !ctx.hid) return;
  const c = cfg();
  if (!ctx.house?.calendarFeed) {
    root.innerHTML = `<div class="view-head"><h1>Tiempo</h1></div><div class="empty"><strong>Falta conectar el programa de Google</strong>La previsión de AEMET llega a través de vuestro programa de Google (pestaña Calendario → Lectura del calendario).</div>`;
    return;
  }
  const a = analysis();
  const ago = fetchedAt ? Math.round((Date.now() - fetchedAt) / 60000) : null;
  const next24 = a ? a.hours.slice(0, 24) : [];
  const maxMm = Math.max(1, ...next24.map((x) => x.rain));
  const dayBlock = (x, label) => {
    if (!x) return "";
    const rain = x.spans.length ? `Lluvia ${x.spans.map((s) => `de <b>${s.from} a ${s.to} h</b>`).join(" y ")} · <b>${fmtMm(x.mm)} mm</b> · hasta ${Math.round(x.maxProb)} %`
      : x.maxProb >= RAIN_PROB ? `Puede llover: <b>${Math.round(x.maxProb)} %</b>${periodText(x.hs)}`
      : x.maxProb > 0 ? `Poca probabilidad de lluvia (${Math.round(x.maxProb)} %)` : "Sin lluvia prevista";
    const temps = x.hs.map((h) => h.temp).filter((v) => v != null);
    return `<div class="wx-day ${x.spans.length || x.maxProb >= RAIN_PROB ? "wet" : ""}">
      <span class="wx-day-label">${label}</span>
      <span class="wx-day-rain">${x.spans.length || x.maxProb >= RAIN_PROB ? "☔ " : ""}${rain}</span>
      ${temps.length ? `<span class="muted small-print">${Math.round(Math.min(...temps))}° a ${Math.round(Math.max(...temps))}°${x.gust ? ` · rachas de ${Math.round(x.gust)} km/h` : ""}</span>` : ""}
    </div>`;
  };
  root.innerHTML = `
    <div class="view-head"><h1>Tiempo</h1><button class="link small" id="wx-edit">${esc(c.place)} · ${esc(c.munName)}</button></div>
    <div class="feed-status">
      <span class="muted">${status === "loading" ? '<span class="spinner"></span>Consultando AEMET…' : ago != null ? `Actualizado hace ${ago < 1 ? "un momento" : ago + " min"}` : ""}</span>
      <button class="link small" id="wx-refresh">Actualizar</button>
    </div>
    ${status === "error" ? `<p class="note">${esc(errorMsg)}</p>` : ""}
    ${!a ? (status === "loading" ? "" : `<div class="empty"><strong>Sin previsión todavía</strong>Pulsa «Actualizar».</div>`) : `
    ${a.alerts.length ? `<ul class="wx-alerts">${a.alerts.map((x) => `<li class="wx-alert ${x.kind}"><span aria-hidden="true">${{ rain: "☔", wind: "💨", "wind-strong": "🌬️", storm: "⛈️", snow: "❄️" }[x.kind]}</span>${esc(x.text)}</li>`).join("")}</ul>`
      : `<p class="wx-ok">Ni lluvia ni viento fuerte previstos para hoy y mañana.</p>`}
    <section class="panel">
      ${dayBlock(a.today, "Hoy")}
      ${dayBlock(a.tomorrow, "Mañana")}
    </section>
    <section class="panel">
      <h2>Próximas 24 horas</h2>
      <div class="wx-hours" role="list">${next24.map((x) => `<div class="wx-h${x.rain >= 0.1 ? " wet" : ""}" role="listitem" aria-label="${x.h} h: ${x.temp ?? "?"} grados, ${esc(x.sky)}, lluvia ${fmtMm(x.rain)} mm${x.prob != null ? `, probabilidad ${Math.round(x.prob)} %` : ""}">
        <span class="wx-h-h">${hLabel(x.h)}</span>
        <span class="wx-h-ico" title="${esc(x.sky)}">${icon(x.code)}</span>
        <span class="wx-h-t">${x.temp != null ? Math.round(x.temp) + "°" : ""}</span>
        <span class="wx-h-bar"><span style="height:${Math.min(100, (x.rain / maxMm) * 100)}%"></span></span>
        <span class="wx-h-mm">${x.rain >= 0.1 ? fmtMm(x.rain) : x.trace ? "Ip" : ""}</span>
        <span class="wx-h-p">${x.prob != null ? Math.round(x.prob) + "%" : ""}</span>
        <span class="wx-h-w">${x.gust ? Math.round(x.gust) : x.wind != null ? Math.round(x.wind) : ""}</span>
      </div>`).join("")}</div>
      <p class="muted small-print">Barras: lluvia en mm por hora. % = probabilidad de lluvia. Última fila: viento (o rachas) en km/h. «Ip» = lluvia inapreciable.</p>
    </section>
    <section class="panel">
      <h2>Próximos días</h2>
      <ul class="wx-days">${a.days.map((d) => `<li>
        <span class="wx-d-day">${esc(d.date === ymd() ? "Hoy" : fmtDay(d.date))}</span>
        <span class="wx-d-ico" title="${esc(d.sky)}">${icon(d.code)}</span>
        <span class="wx-d-t">${d.max != null ? `<b>${Math.round(d.max)}°</b>` : ""} ${d.min != null ? `<span class="muted">${Math.round(d.min)}°</span>` : ""}</span>
        <span class="wx-d-p ${d.prob >= RAIN_PROB ? "wet" : ""}">${d.prob != null ? `☂ ${Math.round(d.prob)} %` : ""}</span>
        <span class="wx-d-w ${d.gust >= GUST ? "windy" : ""}">${d.gust ? `💨 ${Math.round(d.gust)}` : ""}</span>
      </li>`).join("")}</ul>
    </section>`}
    <p class="muted small-print">Fuente: AEMET (Agencia Estatal de Meteorología), previsión para el municipio de ${esc(data?.municipio || c.munName)}${data?.elaborado ? `, elaborada el ${esc(fmtDayLong(String(data.elaborado).slice(0, 10)))} a las ${esc(String(data.elaborado).slice(11, 16))}` : ""}. Avisos de BRETONA: lluvia si se prevé al menos 0,1 mm o una probabilidad del ${RAIN_PROB} %; viento si hay rachas de ${GUST} km/h o más. Para avisos oficiales, consulta aemet.es.</p>`;
}

/* ---------- Eventos ---------- */
let pick = null;
document.addEventListener("click", async (e) => {
  if (!e.target.closest("#view-tiempo")) return;
  if (e.target.closest("#wx-refresh")) return refresh(true);
  if (e.target.closest("#wx-edit")) {
    const c = cfg(); pick = { mun: c.mun, munName: c.munName };
    $("wx-place").value = c.place; $("wx-mun-now").textContent = `${c.munName} (${c.mun})`; $("wx-q").value = ""; $("wx-results").innerHTML = "";
    $("dlg-weather").showModal();
  }
});
$("wx-search").addEventListener("click", async () => {
  const q = $("wx-q").value.trim(); if (q.length < 3) return;
  $("wx-results").innerHTML = `<li class="muted"><span class="spinner"></span>Buscando…</li>`;
  try {
    const d = await callScript({ tipo: "municipios", q });
    if (d.error) throw new Error(d.error);
    $("wx-results").innerHTML = (d.municipios || []).map((m) => `<li><button class="link" type="button" data-mun="${esc(m.id)}" data-name="${esc(m.nombre)}">${esc(m.nombre)}</button></li>`).join("") || `<li class="muted">No hay municipios con ese nombre.</li>`;
  } catch (err) { $("wx-results").innerHTML = `<li class="note">${esc(err.message === "clave" ? CLAVE_MSG : "No se ha podido buscar: " + err.message)}</li>`; }
});
$("wx-results").addEventListener("click", (e) => {
  const b = e.target.closest("[data-mun]"); if (!b) return;
  pick = { mun: b.dataset.mun, munName: b.dataset.name };
  $("wx-mun-now").textContent = `${pick.munName} (${pick.mun})`;
  $("wx-results").innerHTML = "";
});
$("wx-form").addEventListener("submit", (e) => {
  if (e.submitter?.value !== "save") return;
  ctx.F.updateDoc(houseRef(), { weather: { place: $("wx-place").value.trim().slice(0, 60) || DEFAULTS.place, mun: pick?.mun || cfg().mun, munName: pick?.munName || cfg().munName } })
    .then(() => toast("Ubicación guardada")).catch(failed);
});
