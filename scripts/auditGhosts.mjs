// Auditoría de inconsistencias mesas<->reservas (solo lectura).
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
  const tol = 5 * 60 * 1000;

  // ---- Tablas ----
  const tablesSnap = await db.collection("tables").get();
  const tables = tablesSnap.docs.map((d) => ({ id: String(d.id), ...d.data() }));

  // ---- Reservas por estado ----
  const resSnap = await db.collection("reservations").get();
  const res = resSnap.docs.map((d) => ({ id: String(d.id), ...d.data() }));
  const byStatus = {};
  for (const r of res) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;
  console.log("== Reservas por estado ==", byStatus, "total:", res.length);

  const live = (r) => ["RESERVED", "WAITING", "OFFERED", "WAITLIST", "SEATED"].includes(r.status);

  // Índice: reservas vivas por mesa
  const liveByTable = new Map();
  for (const r of res) {
    if (!live(r)) continue;
    const ids = Array.isArray(r.tableIds) ? r.tableIds : r.tableId ? [r.tableId] : [];
    for (const id of ids) {
      const k = String(id);
      if (!liveByTable.has(k)) liveByTable.set(k, []);
      liveByTable.get(k).push(r);
    }
  }

  console.log("\n== TABLAS ==");
  for (const t of tables) {
    const problems = [];
    const next = typeof t.nextReservedFor === "number" ? t.nextReservedFor : null;
    const curResId = t.currentReservationId ? String(t.currentReservationId) : null;
    const liveRes = liveByTable.get(String(t.id)) ?? [];
    const liveSeated = liveRes.filter((r) => r.status === "SEATED");
    const liveBooked = liveRes.filter((r) => ["RESERVED", "WAITING", "OFFERED"].includes(r.status));

    if (t.status === "OCUPADA" && liveSeated.length === 0) {
      problems.push(`OCUPADA huérfana (curRes=${curResId ?? "null"})`);
    }
    if (t.status !== "OCUPADA" && curResId) {
      problems.push(`status=${t.status} pero tiene currentReservationId=${curResId}`);
    }
    if (t.status === "OCUPADA" && liveSeated.length > 0) {
      // ¿su curRes apunta a una reserva muerta aunque haya otra viva?
      const curOk = liveSeated.some((r) => r.id === curResId);
      if (curResId && !curOk) problems.push(`currentReservationId=${curResId} no es la SEATED viva`);
      if (!curResId) problems.push("OCUPADA sin currentReservationId");
    }
    if (next && next < now - 24 * 60 * 60 * 1000) {
      problems.push(`nextReservedFor vencido (${fmt(next)})`);
    }
    if (next) {
      const near = liveBooked.some((r) => typeof r.reservedFor === "number" && Math.abs(r.reservedFor - next) <= tol);
      const anyFuture = liveBooked.some((r) => typeof r.reservedFor === "number" && r.reservedFor > now - 3 * 60 * 60 * 1000);
      if (!near && !anyFuture) problems.push(`nextReservedFor=${fmt(next)} sin reserva viva cerca`);
    }
    if (t.status === "RESERVADA" && liveBooked.length === 0) {
      problems.push("RESERVADA sin reserva viva");
    }
    if (t.status === "POR_LIMPIAR") {
      problems.push("POR_LIMPIAR (estado manual)");
    }

    if (problems.length) {
      console.log(`  Mesa ${t.name ?? t.id} [${t.status}]:`);
      for (const p of problems) console.log(`    - ${p}`);
      for (const r of liveRes) {
        console.log(`      ref: ${r.id} ${r.status} ${r.customerNameSnapshot ?? "?"} for=${fmt(r.reservedFor)}`);
      }
    }
  }

  console.log("\n== RESERVAS FANTASMA ==");
  const dayAgo = now - 24 * 60 * 60 * 1000;
  for (const r of res) {
    const problems = [];
    const tids = Array.isArray(r.tableIds) ? r.tableIds : r.tableId ? [r.tableId] : [];

    if (r.status === "SEATED") {
      // ¿alguna mesa la sigue teniendo como OCUPADA?
      const stillOccupied = tids.some((id) => {
        const t = tables.find((x) => String(x.id) === String(id));
        return t && t.status === "OCUPADA";
      }) || tables.some((t) => String(t.currentReservationId ?? "") === r.id && t.status === "OCUPADA");
      if (!stillOccupied) problems.push("SEATED sin mesa ocupada (fantasma)");
      if (typeof r.seatedAt === "number" && r.seatedAt < dayAgo) {
        problems.push(`SEATED desde ${fmt(r.seatedAt)} (>24h)`);
      }
    }
    if (["RESERVED", "WAITING", "OFFERED"].includes(r.status)) {
      const rf = typeof r.reservedFor === "number" ? r.reservedFor : null;
      if (rf && rf < now - 3 * 60 * 60 * 1000) {
        problems.push(`${r.status} con fecha pasada (${fmt(rf)})`);
      }
      if (!rf && r.status === "RESERVED") problems.push("RESERVED sin fecha");
    }
    if (r.status === "WAITLIST" && typeof r.createdAt === "number" && r.createdAt < dayAgo) {
      problems.push(`WAITLIST de hace >24h (${fmt(r.createdAt)})`);
    }

    if (problems.length) {
      console.log(`  ${r.id} [${r.status}] ${r.customerNameSnapshot ?? "?"} mesas=${JSON.stringify(tids)} created=${fmt(r.createdAt)} seatedAt=${fmt(r.seatedAt)} for=${fmt(r.reservedFor)}`);
      for (const p of problems) console.log(`    - ${p}`);
    }
  }

  // ---- Pickups abiertos ----
  try {
    const pk = await db.collection("pickups").where("status", "==", "OPEN").get();
    if (pk.size) {
      console.log("\n== PICKUPS ABIERTOS ==");
      for (const d of pk.docs) {
        const p = d.data();
        console.log(`  ${d.id} ${p.name ?? "?"} created=${fmt(p.createdAt)} note=${p.note ?? ""}`);
      }
    }
  } catch {}
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
