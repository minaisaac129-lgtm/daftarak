// Daftarak push sender — runs on GitHub Actions every ~10 minutes.
// 1) sends messages queued from the admin dashboard (collection "pushq")
// 2) once an hour (12:00–20:59 Cairo) sends automatic trial reminders, max one per device per day.
// Secrets: FIREBASE_SA (service-account JSON), VAPID_PRIVATE.
import admin from "firebase-admin";
import webpush from "web-push";

const VAPID_PUBLIC = "BO3Mi0G5Nj6-jkTHzXACpaGaUbNhT6pJiy5YNk9mas_It10A6oMn3mL11ooTj9GS_4ozupYT_Nao1xOYUR-wUOE";
const TRIAL_DAYS = 5, DAY = 864e5;
if (!process.env.FIREBASE_SA || !process.env.VAPID_PRIVATE) { console.log("push not configured yet — add FIREBASE_SA and VAPID_PRIVATE secrets"); process.exit(0); }
admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SA)) });
const db = admin.firestore();
webpush.setVapidDetails("mailto:mina.isaac129@gmail.com", VAPID_PUBLIC, process.env.VAPID_PRIVATE);

const ms = v => (v && v.toMillis ? v.toMillis() : v ? new Date(v).getTime() : 0);
let installs = null;
async function loadInstalls() {
  if (installs) return installs;
  installs = [];
  (await db.collection("installs").get()).forEach(d => installs.push({ id: d.id, ...d.data() }));
  return installs;
}
const hasSub = r => typeof r.push === "string" && r.push.startsWith("{");
async function send(r, msg) {
  try {
    await webpush.sendNotification(JSON.parse(r.push), JSON.stringify(msg), { TTL: 86400, urgency: "normal" });
    return true;
  } catch (e) {
    if (e.statusCode === 404 || e.statusCode === 410) await db.collection("installs").doc(r.id).update({ push: "" }).catch(() => {});
    console.log("fail", r.dev, e.statusCode || e.message);
    return false;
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
const q = await db.collection("pushq").where("status", "==", "pending").get();
for (const d of q.docs) {
  const m = d.data();
  await d.ref.update({ status: "sending" });
  const list = (await loadInstalls()).filter(r => hasSub(r) && match(r, m.target, m.dev));
  let ok = 0;
  for (const r of list) if (await send(r, { title: m.title, body: m.body, tag: "msg-" + d.id })) ok++;
  await d.ref.update({ status: "sent", sent: ok, failed: list.length - ok, sentAt: new Date().toISOString() });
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
    if (await send(r, { ...MSG[st], tag: "auto-" + st })) {
      n++;
      await db.collection("pushlog").doc(r.id).set({ dev: r.dev || "", last: new Date().toISOString(), stages: { ...(lg.stages || {}), [st]: new Date().toISOString() } }, { merge: true });
    }
  }
  console.log("auto reminders sent:", n);
}
process.exit(0);
