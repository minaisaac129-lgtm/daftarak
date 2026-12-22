// Daftarak push sender — runs on GitHub Actions every ~10 minutes.
// 1) sends messages queued from the admin dashboard (collection "pushq")
// 2) once an hour (12:00–20:59 Cairo) sends automatic trial reminders, max one per device per day.
// No secrets: Google access comes from GitHub OIDC (Workload Identity Federation).
import { Firestore } from "@google-cloud/firestore";
import webpush from "web-push";
import { GoogleAuth } from "google-auth-library";

import fs from "node:fs";
const TRIAL_DAYS = 5, DAY = 864e5;
// Auth: keyless — GitHub OIDC → Google Workload Identity Federation (no stored secrets).
const db = new Firestore({ projectId: "daftarak-b8a67" });
// VAPID keys live only in Firestore (secrets/vapid — no client access). Generated on first run.
const vref = db.collection("secrets").doc("vapid");
let vk = (await vref.get()).data();
if (!vk || !vk.privateKey) { vk = webpush.generateVAPIDKeys(); await vref.set(vk); console.log("generated new VAPID keys"); }
webpush.setVapidDetails("mailto:mina.isaac129@gmail.com", vk.publicKey, vk.privateKey);
// publish the PUBLIC key for the app (committed by the workflow if it changed)
const pub = JSON.stringify({ vapid: vk.publicKey }) + "\n";
if (!fs.existsSync("push.json") || fs.readFileSync("push.json", "utf8") !== pub) fs.writeFileSync("push.json", pub);

const ms = v => (v && v.toMillis ? v.toMillis() : v ? new Date(v).getTime() : 0);
let installs = null;
async function loadInstalls() {
  if (installs) return installs;
  installs = [];
  (await db.collection("installs").get()).forEach(d => installs.push({ id: d.id, ...d.data() }));
  return installs;
}
const hasSub = r => typeof r.push === "string" && r.push.startsWith("{");
// SECURITY: installs.push is written by the (untrusted) client. Only send to the real browser push services, never to an arbitrary URL.
const PUSH_HOSTS = [/(^|\.)fcm\.googleapis\.com$/, /(^|\.)push\.services\.mozilla\.com$/, /(^|\.)notify\.windows\.com$/, /(^|\.)push\.apple\.com$/];
function validSub(sub) {
  try {
    const u = new URL(sub.endpoint);
    return u.protocol === "https:" && !u.port && PUSH_HOSTS.some(rx => rx.test(u.hostname)) && sub.keys && typeof sub.keys.p256dh === "string" && typeof sub.keys.auth === "string";
  } catch { return false; }
}
// FCM (native Android app 1.0.3+): installs.push = {"fcm":"<token>"}. Shown by the app itself, under its own name and icon.
const FCM_URL = "https://fcm.googleapis.com/v1/projects/daftarak-b8a67/messages:send";
const fcmAuth = new GoogleAuth({ scopes: ["https://www.googleapis.com/auth/firebase.messaging"] });
const validFcm = t => typeof t === "string" && /^[A-Za-z0-9_:\-]{20,400}$/.test(t);
async function sendFcm(r, token, msg) {
  if (!validFcm(token)) { console.log("skip invalid fcm token", r.dev); return "invalid"; }
  const client = await fcmAuth.getClient();
  const data = { title: String(msg.title || ""), body: String(msg.body || ""), tag: String(msg.tag || "df"), url: "https://daftarak-eg.com/app/?src=twa" };
  try {
    await client.request({ url: FCM_URL, method: "POST", data: { message: { token, data, android: { priority: "HIGH", ttl: "86400s" } } } });
    return "ok";
  } catch (e) {
    const code = e.response?.status || 0, st = e.response?.data?.error?.details?.find?.(x => x.errorCode)?.errorCode || e.response?.data?.error?.status || "";
    if (code === 404 || st === "UNREGISTERED") { await db.collection("installs").doc(r.id).update({ push: "" }).catch(() => {}); console.log("gone(fcm)", r.dev, code, st); return "gone"; }
    console.log("fail(fcm)", r.dev, code, st || e.message);
    return code === 401 || code === 403 ? "auth" : code >= 500 ? "server" : "error";
  }
}
// returns "ok" or a reason code, so the dashboard can say WHY a send failed
async function send(r, msg) {
  try {
    const sub = JSON.parse(r.push);
    if (sub && sub.fcm) return await sendFcm(r, sub.fcm, msg);
    if (!validSub(sub)) { console.log("skip invalid push endpoint", r.dev); return "invalid"; }
    await webpush.sendNotification(sub, JSON.stringify(msg), { TTL: 86400, urgency: "normal" });
    return "ok";
  } catch (e) {
    const code = e.statusCode || 0;
    if (code === 404 || code === 410) { await db.collection("installs").doc(r.id).update({ push: "" }).catch(() => {}); console.log("gone", r.dev, code); return "gone"; }
    console.log("fail", r.dev, code || e.message);
    return code === 401 || code === 403 ? "auth" : code >= 500 ? "server" : "error";
  }
}
const match = (r, target, dev) => {
  const now = Date.now(), trialEnd = ms(r.firstRun) + TRIAL_DAYS * DAY;
  switch (target) {
    case "trial": return !r.activated && !r.expired && now < trialEnd;
    case "expired": return !r.activated && (r.expired || now >= trialEnd);
    case "active": return !!r.activated;
    case "idle": return now - ms(r.lastSeen) > 2 * DAY;
    case "dev": return String(r.dev || "").toUpperCase() === String(dev || "").trim().toUpperCase();
    default: return true;
  }
};

// ---------- 1) queued messages from the dashboard
const STALE = 20 * 60e3;   // a run that died midway leaves "sending" behind: pick it up again after 20 minutes
const qPending = (await db.collection("pushq").where("status", "==", "pending").get()).docs;
const qStale = (await db.collection("pushq").where("status", "==", "sending").get()).docs.filter(d => Date.now() - ms(d.data().startedAt) > STALE);
for (const d of [...qPending, ...qStale]) {
  const m = d.data();
  await d.ref.update({ status: "sending", startedAt: new Date().toISOString() });
  const audience = (await loadInstalls()).filter(r => match(r, m.target, m.dev)), list = audience.filter(hasSub), reasons = {};
  let ok = 0;
  for (const r of list) { const res = await send(r, { title: m.title, body: m.body, tag: "msg-" + d.id }); if (res === "ok") ok++; else reasons[res] = (reasons[res] || 0) + 1; }
  await d.ref.update({ status: "sent", sent: ok, failed: list.length - ok, noPush: audience.length - list.length, reasons, sentAt: new Date().toISOString() });
  // also publish as in-app news (shown inside the app on next open — PC and phones without push)
  let news = []; try { news = JSON.parse(fs.readFileSync("news.json", "utf8")).items || []; } catch {}
  news = [{ id: d.id, title: m.title, body: m.body, target: m.target || "all", dev: m.dev || "", at: m.at || new Date().toISOString() }, ...news.filter(x => x.id !== d.id)].slice(0, 15);
  fs.writeFileSync("news.json", JSON.stringify({ items: news }, null, 1) + "\n");
  console.log("queued", d.id, ok, "/", list.length);
}

// ---------- 2) automatic trial reminders
const cairoHour = +new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hour12: false, timeZone: "Africa/Cairo" }).format(new Date());
const minute = new Date().getUTCMinutes();
if (process.env.FORCE_AUTO === "1" || (cairoHour >= 12 && cairoHour <= 20 && minute < 12)) {
  const logs = {};
  (await db.collection("pushlog").get()).forEach(d => logs[d.id] = d.data());
  const now = Date.now();
  const MSG = {
    idle: { title: "📒 دفترك مستنيك!", body: "سجّل مبيعات النهارده في دقيقة واعرف كسبت كام 💰" },
    ending: { title: "⏳ فاضل يوم على التجربة", body: "فعّل دفترك دلوقتي واحتفظ بكل أصنافك وفواتيرك" },
    ended: { title: "التجربة خلصت — بياناتك لسه محفوظة ✅", body: "فعّل دفترك وكمّل شغلك من نفس المكان. كلمنا على واتساب" },
  };
  let n = 0;
  for (const r of await loadInstalls()) {
    if (!hasSub(r) || r.activated) continue;
    const lg = logs[r.id] || { stages: {} };
    if (now - ms(lg.last) < 20 * 3600e3) continue;
    const trialEnd = ms(r.firstRun) + TRIAL_DAYS * DAY;
    let st = null;
    if (now >= trialEnd || r.expired) { if (now < trialEnd + 3 * DAY || r.expired) st = "ended"; }
    else if (trialEnd - now < DAY) st = "ending";
    else if (now - ms(r.lastSeen) > 2 * DAY) st = "idle";
    if (!st || lg.stages?.[st]) continue;
    if ((await send(r, { ...MSG[st], tag: "auto-" + st })) === "ok") {
      n++;
      await db.collection("pushlog").doc(r.id).set({ dev: r.dev || "", last: new Date().toISOString(), stages: { ...(lg.stages || {}), [st]: new Date().toISOString() } }, { merge: true });
    }
  }
  console.log("auto reminders sent:", n);
}
process.exit(0);
