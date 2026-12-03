// Limpieza única de fantasmas (misma lógica que sweepStaleReservations):
//  - RESERVED/WAITING/OFFERED con fecha >6h pasada → NO_SHOW
//  - SEATED >12h → COMPLETED + libera sus mesas
//  - WAITLIST >24h → CANCELLED
//  - OCUPADA sin SEATED viva → LIBRE; RESERVADA sin reserva viva → LIBRE
//  - nextReservedFor muerto → se recalcula o limpia
// Uso: node scripts/sanitizeGhosts.mjs [--dry]
import fs from "node:fs";
import path from "node:path";
import admin from "firebase-admin";

function loadEnvLocal() {
  const p = path.join(process.cwd(), ".env.local");
  if (!fs.existsSync(p)) return;
  const raw = fs.readFileSync(p, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf("=");
    if (idx <= 0) continue;
    const key = trimmed.slice(0, idx).trim();
    let val = trimmed.slice(idx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] == null) process.env[key] = val;
  }
}

function required(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env var ${name}`);
  return v;
}

const dry = process.argv.includes("--dry");
const fmt = (ms) => (typeof ms === "number" && ms > 0 ? new Date(ms).toISOString() : "-");

async function main() {
  loadEnvLocal();
  if (!admin.apps.length) {
    admin.initializeApp({
      credential: admin.credential.cert({
        projectId: required("FIREBASE_PROJECT_ID"),
        clientEmail: required("FIREBASE_CLIENT_EMAIL"),
        privateKey: required("FIREBASE_PRIVATE_KEY").replace(/\\n/g, "\n")
      })
    });
  }
  const db = admin.firestore();
  const now = Date.now();
  const bookedStaleMs = 6 * 60 * 60 * 1000;
  const seatedStaleMs = 12 * 60 * 60 * 1000;
  const waitlistStaleMs = 24 * 60 * 60 * 1000;
  const bookedRelevantMs = 3 * 60 * 60 * 1000;

  const statuses = ["RESERVED", "WAITING", "OFFERED", "SEATED", "WAITLIST"];
  const snaps = await Promise.all(
    statuses.map((s) => db.collection("reservations").where("status", "==", s).limit(500).get())
  );
  const liveDocs = snaps.flatMap((s) => s.docs.map((d) => ({ id: String(d.id), ...(d.data() || {}) })));

  const batch = db.batch();
  const closedIds = new Set();
  const tablesToCheck = new Set();
  const tidsOf = (r) => (Array.isArray(r.tableIds) ? r.tableIds : r.tableId ? [r.tableId] : []).map(String);

  let noShow = 0, completed = 0, cancelled = 0, freed = 0, pointers = 0, ops = 0;

  for (const r of liveDocs) {
    const ref = db.collection("reservations").doc(r.id);
    const rf = typeof r.reservedFor === "number" ? Number(r.reservedFor) : null;
    const seatedAt = typeof r.seatedAt === "number" ? Number(r.seatedAt) : null;
    const createdAt = typeof r.createdAt === "number" ? Number(r.createdAt) : null;
    const st = String(r.status ?? "");

    if (["RESERVED", "WAITING", "OFFERED"].includes(st)) {
      const basis = rf ?? createdAt;
      if (basis && basis < now - bookedStaleMs) {
        console.log(`  NO_SHOW  ${r.id} ${r.customerNameSnapshot ?? "?"} for=${fmt(rf)}`);
        if (!dry) batch.update(ref, { status: "NO_SHOW", updatedAt: now });
        noShow++; ops++; closedIds.add(r.id);
        tidsOf(r).forEach((id) => tablesToCheck.add(id));
      }
    } else if (st === "WAITLIST") {
      if (createdAt && createdAt < now - waitlistStaleMs) {
        console.log(`  CANCEL   ${r.id} ${r.customerNameSnapshot ?? "?"} created=${fmt(createdAt)}`);
        if (!dry) batch.update(ref, { status: "CANCELLED", updatedAt: now });
        cancelled++; ops++; closedIds.add(r.id);
      }
    } else if (st === "SEATED") {
      if (seatedAt && seatedAt < now - seatedStaleMs) {
        console.log(`  COMPLETE ${r.id} ${r.customerNameSnapshot ?? "?"} seatedAt=${fmt(seatedAt)}`);
        if (!dry)
          batch.update(ref, {
            status: "COMPLETED",
            completedAt: seatedAt + 2 * 60 * 60 * 1000,
            activeTableIds: null,
            updatedAt: now
          });
        completed++; ops++; closedIds.add(r.id);
        tidsOf(r).forEach((id) => tablesToCheck.add(id));
      }
    }
  }

  const liveBooked = liveDocs.filter(
    (r) => !closedIds.has(r.id) && ["RESERVED", "WAITING", "OFFERED"].includes(String(r.status)) && typeof r.reservedFor === "number"
  );
  const bookedForTable = (tid) =>
    liveBooked.filter((r) => tidsOf(r).includes(tid) && Number(r.reservedFor) > now - bookedRelevantMs).map((r) => Number(r.reservedFor));

  const stillSeated = liveDocs.filter((r) => !closedIds.has(r.id) && String(r.status) === "SEATED");
  const seatedOnTable = (tid) =>
    stillSeated.some(
      (r) => tidsOf(r).includes(tid) || (Array.isArray(r.activeTableIds) && r.activeTableIds.map(String).includes(tid))
    );

  const tablesSnap = await db.collection("tables").get();
  for (const td of tablesSnap.docs) {
    const tid = String(td.id);
    const t = td.data() || {};
    const st = String(t.status ?? "");
    const next = typeof t.nextReservedFor === "number" ? Number(t.nextReservedFor) : null;
    const curRes = t.currentReservationId ? String(t.currentReservationId) : null;

    const liveTimes = bookedForTable(tid);
    const properNext = liveTimes.length ? Math.min(...liveTimes) : null;
    const isOccupied = seatedOnTable(tid);

    const patch = {};
    const notes = [];
    if (st === "OCUPADA" && !isOccupied) {
      patch.status = "LIBRE";
      patch.currentReservationId = null;
      patch.currentCustomerName = null;
      freed++;
      notes.push("OCUPADA→LIBRE");
    } else if (st === "RESERVADA" && !properNext) {
      patch.status = "LIBRE";
      freed++;
      notes.push("RESERVADA→LIBRE");
    }
    if ((st !== "OCUPADA" || !isOccupied) && curRes && !stillSeated.some((r) => r.id === curRes)) {
      patch.currentReservationId = null;
      patch.currentCustomerName = null;
      notes.push("curRes limpio");
    }
    if (next !== properNext) {
      const nextIsDead = next !== null && !liveTimes.some((rf) => Math.abs(rf - next) <= 5 * 60 * 1000);
      if (next === null || next < now || nextIsDead) {
        patch.nextReservedFor = properNext;
        pointers++;
        notes.push(`next ${fmt(next)}→${fmt(properNext)}`);
      }
    }
    if (Object.keys(patch).length || tablesToCheck.has(tid)) {
      if (notes.length) console.log(`  TABLA    ${t.name ?? tid}: ${notes.join(", ")}`);
      if (!dry) batch.update(td.ref, { ...patch, updatedAt: now });
      ops++;
    }
  }

  if (!dry && ops > 0) await batch.commit();
  console.log(`\n${dry ? "DRY-RUN" : "APLICADO"}: noShow=${noShow} completed=${completed} waitlistCancel=${cancelled} mesasLiberadas=${freed} punteros=${pointers} ops=${ops}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
