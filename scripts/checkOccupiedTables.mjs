// Diagnóstico: mesas OCUPADA y si su reserva sentada sigue viva.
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

async function main() {
  loadEnvLocal();

  const projectId = required("FIREBASE_PROJECT_ID");
  const clientEmail = required("FIREBASE_CLIENT_EMAIL");
  const privateKey = required("FIREBASE_PRIVATE_KEY").replace(/\\n/g, "\n");

  if (!admin.apps.length) {
    admin.initializeApp({
      credential: admin.credential.cert({ projectId, clientEmail, privateKey })
    });
  }

  const db = admin.firestore();

  const tablesSnap = await db.collection("tables").where("status", "in", ["OCUPADA", "RESERVADA"]).get();
  console.log(`Mesas OCUPADA/RESERVADA: ${tablesSnap.size}`);

  for (const tDoc of tablesSnap.docs) {
    const t = tDoc.data();
    const tableId = String(tDoc.id);
    const curRes = t.currentReservationId ? String(t.currentReservationId) : null;

    let resInfo = "sin currentReservationId";
    let resStatus = null;
    if (curRes) {
      const rDoc = await db.collection("reservations").doc(curRes).get();
      if (!rDoc.exists) {
        resInfo = `reserva ${curRes} BORRADA`;
        resStatus = "DELETED";
      } else {
        const r = rDoc.data();
        resStatus = r.status;
        const rf = typeof r.reservedFor === "number" ? new Date(r.reservedFor).toISOString() : "?";
        resInfo = `reserva ${curRes} status=${r.status} reservedFor=${rf} nombre=${r.customerNameSnapshot ?? "?"}`;
      }
    }

    // Buscar cualquier reserva SEATED viva en esta mesa
    const seated = await db
      .collection("reservations")
      .where("status", "==", "SEATED")
      .where("tableIds", "array-contains", tableId)
      .limit(3)
      .get();
    const seated2 = await db
      .collection("reservations")
      .where("status", "==", "SEATED")
      .where("tableId", "==", tableId)
      .limit(3)
      .get();
    const liveSeated = [...seated.docs, ...seated2.docs].length;

    const orphan = !liveSeated && resStatus !== "SEATED";
    console.log(
      `  Mesa ${t.name ?? tableId} (${t.status}) ${orphan ? "** HUERFANA **" : "ok"}: ${resInfo}` +
        (liveSeated ? ` | SEATED vivas: ${liveSeated}` : "") +
        (t.nextReservedFor ? ` | next=${new Date(t.nextReservedFor).toISOString()}` : "")
    );
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
