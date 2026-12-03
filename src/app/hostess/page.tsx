import { firebaseReady, getFloorplanPositions, listOpenPickups, listTables, listWaitingReservations, listWaitlistReservations, sweepStaleReservations } from "@/lib/firestore";
import HostessForm from "./HostessForm";
import { getSessionUser, requireRole } from "@/lib/serverAuth";
import { redirect } from "next/navigation";
import OfflineBanner from "../OfflineBanner";
import QueueableForm from "../QueueableForm";
import { formatDateDDMMYY, formatDateTimeDDMMYYHHMM, formatTimeHHMM, toInputDateTimeParts } from "@/lib/dateFormat";
import { displayTableName, isWaitingRoomTableName } from "@/lib/floorplan";

export const dynamic = "force-dynamic";
export const revalidate = 0;

function badgeClass(status: string) {
  if (status === "LIBRE") return "badge libre";
  if (status === "OCUPADA") return "badge ocupada";
  if (status === "RESERVADA") return "badge reservada";
  return "badge porlimpiar";
}

function waDotClass(status: any) {
  const s = String(status ?? "").trim();
  if (s === "SENT") return "wa-dot sent";
  if (s === "SKIPPED") return "wa-dot skipped";
  if (s === "FAILED") return "wa-dot failed";
  return "wa-dot not-sent";
}

// Seat-target options: operational tables first (numeric), waiting-room
// locations last (alphabetical: Emesa, Periquera, Sala).
function sortedSeatOptions(tables: any[], excludeId?: string) {
  const num = (name: any) => {
    const m = String(name ?? "").match(/\d+/);
    return m ? Number(m[0]) : Number.POSITIVE_INFINITY;
  };
  return tables
    .filter((t) => t.status === "LIBRE" && String(t.id) !== String(excludeId ?? ""))
    .slice()
    .sort((a, b) => {
      const aw = isWaitingRoomTableName(a.name) ? 1 : 0;
      const bw = isWaitingRoomTableName(b.name) ? 1 : 0;
      if (aw !== bw) return aw - bw;
      if (!aw) {
        const d = num(a.name) - num(b.name);
        if (d !== 0) return d;
      }
      return displayTableName(a.name).localeCompare(displayTableName(b.name), "es", { numeric: true });
    });
}

function getTimeZoneOffsetMs(date: Date, timeZone: string) {
  const utcAsTz = new Date(date.toLocaleString("en-US", { timeZone }));
  return date.getTime() - utcAsTz.getTime();
}

function zonedMidnightUtcMs(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);

  const y = Number(parts.find((p) => p.type === "year")?.value);
  const m = Number(parts.find((p) => p.type === "month")?.value);
  const d = Number(parts.find((p) => p.type === "day")?.value);

  const utcMs = Date.UTC(y, m - 1, d, 0, 0, 0, 0);
  const offset = getTimeZoneOffsetMs(new Date(utcMs), timeZone);
  return utcMs + offset;
}

export default async function HostessPage({
  searchParams
}: {
  searchParams?: {
    tableId?: string;
    focusTableId?: string;
    ok?: string;
    err?: string;
    warn?: string;
    future?: string;
    reservedDate?: string;
    reservedTime?: string;
  };
}) {
  try {
    await requireRole(["HOSTESS", "CAJA", "ADMIN", "DIRECTOR"]);
  } catch {
    redirect("/login");
  }

  const u = await getSessionUser();
  const canDelete = u?.role === "ADMIN";

  const selectedTableId = searchParams?.focusTableId
    ? String(searchParams.focusTableId)
    : searchParams?.tableId
      ? String(searchParams.tableId)
      : null;

  const initialReservedDate = searchParams?.reservedDate ? String(searchParams.reservedDate) : undefined;
  const initialReservedTime = searchParams?.reservedTime ? String(searchParams.reservedTime) : undefined;

  const targetMs = (() => {
    const ds = initialReservedDate ? String(initialReservedDate).trim() : "";
    const ts = initialReservedTime ? String(initialReservedTime).trim() : "";
    const m = ds.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const t = ts.match(/^(\d{2}):(\d{2})$/);
    if (!m || !t) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const hh = Number(t[1]);
    const mm = Number(t[2]);
    const dt = new Date(y, mo - 1, d, hh, mm, 0, 0);
    const ms = dt.getTime();
    return Number.isNaN(ms) ? null : ms;
  })();

  const ready = firebaseReady();
  // Self-healing: close reservations left open (past slots, forgotten
  // seatings) and repair stale table state before rendering.
  if (ready) {
    try {
      await sweepStaleReservations();
    } catch {
      // sweep is best-effort; page must still render
    }
  }
  const [tables, waitingWrapped, waitlistWrapped, floorplan, openPickups] = ready
    ? await Promise.all([
        listTables(),
        listWaitingReservations({ allStatuses: false }),
        listWaitlistReservations({ includeOffered: false }),
        getFloorplanPositions(),
        listOpenPickups()
      ])
    : [[], [], [], null, []];

  const focusedTable = selectedTableId ? tables.find((t) => t.id === selectedTableId) ?? null : null;

  const focusedHistoryWrapped = ready && selectedTableId
    ? await listWaitingReservations({ tableId: selectedTableId, allStatuses: true })
    : [];

  const focusedVisits = focusedHistoryWrapped
    .filter((w) => String(w.reservation.tableId ?? "") === String(selectedTableId ?? ""))
    .filter((w) => w.reservation.status === "SEATED" || w.reservation.status === "COMPLETED")
    .map((w) => ({
      id: w.reservation.id,
      status: w.reservation.status,
      seatedAt: typeof (w.reservation as any).seatedAt === "number" ? Number((w.reservation as any).seatedAt) : null,
      completedAt: typeof (w.reservation as any).completedAt === "number" ? Number((w.reservation as any).completedAt) : null,
      createdAt: w.reservation.createdAt,
      updatedAt: w.reservation.updatedAt,
      reservedFor: w.reservation.reservedFor ? Number(w.reservation.reservedFor) : null,
      customerNameSnapshot: w.reservation.customerNameSnapshot ?? null,
      notes: w.reservation.notes ?? null,
      activeTableIds: Array.isArray(w.reservation.activeTableIds)
        ? w.reservation.activeTableIds.map((x) => String(x))
        : Array.isArray(w.reservation.tableIds)
          ? w.reservation.tableIds.map((x) => String(x))
          : w.reservation.tableId
            ? [String(w.reservation.tableId)]
            : [],
      customer: w.customer,
      table: w.table ?? null
    }))
    .sort((a, b) => {
      const aa = a.completedAt ?? a.seatedAt ?? a.updatedAt ?? a.createdAt;
      const bb = b.completedAt ?? b.seatedAt ?? b.updatedAt ?? b.createdAt;
      return bb - aa;
    });

  const focusedVisit = (() => {
    if (!focusedVisits.length) return null;
    if (targetMs == null) return focusedVisits[0];
    const matches = focusedVisits.filter((v) => {
      const start = v.seatedAt ?? v.createdAt;
      const end = v.completedAt ?? (v.status === "SEATED" ? Number.POSITIVE_INFINITY : v.updatedAt ?? v.createdAt);
      return targetMs >= start && targetMs <= end;
    });
    if (matches.length) {
      matches.sort((a, b) => (b.seatedAt ?? b.createdAt) - (a.seatedAt ?? a.createdAt));
      return matches[0];
    }
    // Fallback: closest in time by seatedAt/createdAt.
    const best = focusedVisits
      .slice()
      .sort((a, b) => {
        const da = Math.abs((a.seatedAt ?? a.createdAt) - targetMs);
        const db = Math.abs((b.seatedAt ?? b.createdAt) - targetMs);
        return da - db;
      })[0];
    return best ?? null;
  })();

  const addableTables = focusedVisit?.status === "SEATED"
    ? tables
        .filter((t) => t.status === "LIBRE")
        .filter((t) => !focusedVisit.activeTableIds.includes(String(t.id)))
        .sort((a, b) => {
          const an = Number.parseInt(String(a.name), 10);
          const bn = Number.parseInt(String(b.name), 10);
          if (Number.isFinite(an) && Number.isFinite(bn)) return an - bn;
          return String(a.name).localeCompare(String(b.name));
        })
    : [];

  function formatDuration(ms: number) {
    const totalMin = Math.max(0, Math.round(ms / 60000));
    const h = Math.floor(totalMin / 60);
    const m = totalMin % 60;
    if (h <= 0) return `${m} min`;
    return `${h} h ${String(m).padStart(2, "0")} min`;
  }

  const tz = "America/Mexico_City";
  const now = new Date();

  const todayStartMs = zonedMidnightUtcMs(now, tz);
  const todayEndMs = zonedMidnightUtcMs(new Date(now.getTime() + 36 * 60 * 60 * 1000), tz);

  const focusedQueue = waitingWrapped
    .filter((w) => w.reservation.status === "WAITING" || w.reservation.status === "RESERVED")
    .filter((w) => {
      if (!selectedTableId) return false;
      return String(w.reservation.tableId ?? "") === String(selectedTableId);
    })
    .filter((w) => {
      const rf = w.reservation.reservedFor ? Number(w.reservation.reservedFor) : null;
      if (rf == null) return true;
      // Hide old reservations from past days.
      return rf >= todayStartMs;
    })
    .map((w) => ({
      id: w.reservation.id,
      createdAt: w.reservation.createdAt,
      status: w.reservation.status,
      source: w.reservation.source,
      reservedFor: w.reservation.reservedFor ? new Date(w.reservation.reservedFor) : null,
      partySize: typeof (w.reservation as any).partySize === "number" ? Number((w.reservation as any).partySize) : null,
      customerNameSnapshot: w.reservation.customerNameSnapshot ?? null,
      notes: w.reservation.notes ?? null,
      createdByRole: (w.reservation as any).createdByRole ?? null,
      customer: w.customer,
      table: w.table ?? null,
      tables: w.tables ?? null
    }))
    .sort((a, b) => {
      const aMs = a.reservedFor ? a.reservedFor.getTime() : null;
      const bMs = b.reservedFor ? b.reservedFor.getTime() : null;
      if (aMs != null && bMs != null) return aMs - bMs;
      if (aMs != null && bMs == null) return -1;
      if (aMs == null && bMs != null) return 1;
      return (b.createdAt ?? 0) - (a.createdAt ?? 0);
    });

  const todayStart = new Date(todayStartMs);
  const todayEnd = new Date(todayEndMs);

  const futureKey = String(searchParams?.future ?? "1");
  const futureStart = new Date(todayEnd);
  const futureEnd = new Date(todayEnd);
  if (futureKey === "next3") {
    futureStart.setDate(futureStart.getDate() + 0);
    futureEnd.setDate(futureEnd.getDate() + 3);
  } else if (futureKey === "next7") {
    futureStart.setDate(futureStart.getDate() + 0);
    futureEnd.setDate(futureEnd.getDate() + 7);
  } else {
    const offsetDays = Math.max(1, Math.min(30, Number.parseInt(futureKey, 10) || 1));
    futureStart.setDate(futureStart.getDate() + (offsetDays - 1));
    futureEnd.setDate(futureEnd.getDate() + offsetDays);
  }

  const futureStartMs = zonedMidnightUtcMs(futureStart, tz);
  const futureEndMs = zonedMidnightUtcMs(futureEnd, tz);

  const waiting = waitingWrapped
    .filter((w) => w.reservation.status === "WAITING" || w.reservation.status === "RESERVED")
    .filter((w) => {
      const r = w.reservation;
      if (r.status === "WAITING") return true;
      const ms = typeof r.reservedFor === "number" ? r.reservedFor : null;
      if (!ms) return false;
      return ms >= todayStartMs && ms < todayEndMs;
    })
    .map((w) => ({
      id: w.reservation.id,
      createdAt: w.reservation.createdAt,
      status: w.reservation.status,
      source: w.reservation.source,
      reservedFor: w.reservation.reservedFor ? new Date(w.reservation.reservedFor) : null,
      partySize: typeof (w.reservation as any).partySize === "number" ? Number((w.reservation as any).partySize) : null,
      customerNameSnapshot: w.reservation.customerNameSnapshot ?? null,
      notes: w.reservation.notes ?? null,
      createdByRole: (w.reservation as any).createdByRole ?? null,
      customer: w.customer,
      table: w.table ?? null,
      tables: w.tables ?? null
    }))
    .sort((a, b) => {
      const aMs = a.reservedFor ? a.reservedFor.getTime() : null;
      const bMs = b.reservedFor ? b.reservedFor.getTime() : null;

      // Upcoming reservations first, sorted by time.
      if (aMs != null && bMs != null) return aMs - bMs;
      if (aMs != null && bMs == null) return -1;
      if (aMs == null && bMs != null) return 1;

      // Otherwise keep most-recent first.
      return (b.createdAt ?? 0) - (a.createdAt ?? 0);
    });

  const upcoming = waitingWrapped
    .filter((w) => w.reservation.status === "RESERVED")
    .filter((w) => {
      const ms = typeof w.reservation.reservedFor === "number" ? w.reservation.reservedFor : null;
      if (!ms) return false;
      return ms >= futureStartMs && ms < futureEndMs;
    })
    .map((w) => ({
      id: w.reservation.id,
      createdAt: w.reservation.createdAt,
      status: w.reservation.status,
      source: w.reservation.source,
      reservedFor: w.reservation.reservedFor ? new Date(w.reservation.reservedFor) : null,
      partySize: typeof (w.reservation as any).partySize === "number" ? Number((w.reservation as any).partySize) : null,
      customerNameSnapshot: w.reservation.customerNameSnapshot ?? null,
      notes: w.reservation.notes ?? null,
      createdByRole: (w.reservation as any).createdByRole ?? null,
      customer: w.customer,
      table: w.table ?? null,
      tables: w.tables ?? null
    }))
    .sort((a, b) => {
      const aMs = a.reservedFor ? a.reservedFor.getTime() : 0;
      const bMs = b.reservedFor ? b.reservedFor.getTime() : 0;
      return aMs - bMs;
    });

  const nowMs = Date.now();

  const noShowAfterMs = 10 * 60 * 1000;

  return (
    <div className="hostess-page">
      <div className="hostess-page-left grid" style={{ gap: 16 }}>
        <OfflineBanner />
        {searchParams?.err ? (
          <div className="card" style={{ borderColor: "rgba(255, 59, 48, 0.35)" }}>
            <div style={{ fontWeight: 800 }}>Error</div>
            <div className="small">{String(searchParams.err)}</div>
          </div>
        ) : null}
        {searchParams?.ok ? (
          <div className="card" style={{ borderColor: "rgba(34, 197, 94, 0.35)" }}>
            <div style={{ fontWeight: 800 }}>Listo</div>
            <div className="small">{String(searchParams.ok)}</div>
          </div>
        ) : null}

        {searchParams?.warn ? (
          <div className="card" style={{ borderColor: "rgba(255, 149, 0, 0.35)" }}>
            <div style={{ fontWeight: 800 }}>Aviso</div>
            <div className="small">{String(searchParams.warn)}</div>
          </div>
        ) : null}

        <HostessForm
          tables={tables}
          waitlist={waitlistWrapped}
          initialTableId={searchParams?.tableId ? String(searchParams.tableId) : ""}
          initialReservedDate={initialReservedDate}
          initialReservedTime={initialReservedTime}
          floorplan={floorplan}
        />

        {focusedTable ? (
          <div className="card" style={{ borderColor: "rgba(168, 85, 247, 0.28)" }}>
            <div className="row" style={{ justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
              <div>
                <div style={{ fontWeight: 900 }}>{displayTableName(focusedTable.name)}</div>
                <div className="small" style={{ opacity: 0.85 }}>
                  Acciones rápidas (Sentar / No show)
                </div>
                {targetMs != null ? (
                  <div className="small" style={{ marginTop: 4 }}>
                    Consulta: {formatDateDDMMYY(targetMs)}, {formatTimeHHMM(targetMs)}
                  </div>
                ) : null}
              </div>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                {canDelete && focusedQueue.length === 0 ? (
                  <form action="/api/admin/tables/clear-next" method="post">
                    <input type="hidden" name="tableId" value={focusedTable.id} />
                    <button className="btn secondary" type="submit">
                      Limpiar reserva
                    </button>
                  </form>
                ) : null}
                <a className="badge" href="/hostess">
                  Quitar filtro
                </a>
              </div>
            </div>

            <div className="card" style={{ marginTop: 10, background: "rgba(255, 255, 255, 0.72)" }}>
              <div style={{ fontWeight: 900 }}>Vista previa (visita)</div>
              {!focusedVisit ? (
                <div className="small" style={{ marginTop: 6 }}>
                  Sin datos de visita para esta mesa.
                </div>
              ) : (
                <div className="small" style={{ marginTop: 6 }}>
                  <div style={{ fontWeight: 900, fontSize: 16 }}>{focusedVisit.customer?.name ?? "(Sin nombre)"}</div>
                  {focusedVisit.customer?.phone ? <div>{focusedVisit.customer.phone}</div> : null}
                  {focusedVisit.customer?.email ? <div>{focusedVisit.customer.email}</div> : null}
                  <div style={{ marginTop: 6 }}>
                    Estado: <span className={badgeClass(focusedVisit.status)}>{focusedVisit.status}</span>
                  </div>
                  {focusedVisit.seatedAt ? (
                    <div>Sentado: {formatDateTimeDDMMYYHHMM(focusedVisit.seatedAt)}</div>
                  ) : (
                    <div>Sentado: —</div>
                  )}
                  {focusedVisit.completedAt ? (
                    <div>Liberación: {formatDateTimeDDMMYYHHMM(focusedVisit.completedAt)}</div>
                  ) : (
                    <div>Liberación: —</div>
                  )}
                  {focusedVisit.seatedAt && focusedVisit.completedAt ? (
                    <div>Permanencia: {formatDuration(focusedVisit.completedAt - focusedVisit.seatedAt)}</div>
                  ) : null}
                  {focusedVisit.notes ? <div style={{ marginTop: 6 }}>Notas: {focusedVisit.notes}</div> : null}
                  {focusedVisit.status === "SEATED" && addableTables.length > 0 ? (
                    <>
                      <QueueableForm action="/api/tables/add" style={{ marginTop: 10 }}>
                        <input type="hidden" name="reservationId" value={focusedVisit.id} />
                        <div className="row" style={{ gap: 8, alignItems: "center" }}>
                          <select className="input" name="tableId" required defaultValue="">
                            <option value="" disabled>
                              Sumar mesa al grupo…
                            </option>
                            {addableTables.map((t) => (
                              <option key={t.id} value={t.id}>
                                Mesa {displayTableName(t.name)}
                              </option>
                            ))}
                          </select>
                          <button className="btn secondary" type="submit" style={{ flex: "0 0 auto" }}>
                            Sumar
                          </button>
                        </div>
                      </QueueableForm>
                      <QueueableForm action="/api/tables/move" style={{ marginTop: 8 }}>
                        <input type="hidden" name="reservationId" value={focusedVisit.id} />
                        <input type="hidden" name="fromTableId" value={focusedTable.id} />
                        <div className="row" style={{ gap: 8, alignItems: "center" }}>
                          <select className="input" name="toTableId" required defaultValue="">
                            <option value="" disabled>
                              Mover esta mesa a…
                            </option>
                            {addableTables.map((t) => (
                              <option key={t.id} value={t.id}>
                                Mesa {displayTableName(t.name)}
                              </option>
                            ))}
                          </select>
                          <button className="btn secondary" type="submit" style={{ flex: "0 0 auto" }}>
                            Mover
                          </button>
                        </div>
                      </QueueableForm>
                    </>
                  ) : null}
                </div>
              )}
            </div>

            <div className="grid" style={{ marginTop: 10 }}>
              {focusedQueue.length === 0 ? <div className="small">Sin reservas/en espera para esta mesa</div> : null}
              {focusedQueue.map((r) => (
                <div key={r.id} className="card" style={{ background: "rgba(255, 255, 255, 0.72)" }}>
                  <div className="row" style={{ justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                    <div>
                      <div className="row" style={{ fontWeight: 800, gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                        {r.reservedFor ? (
                          <span
                            className="badge"
                            style={{
                              fontSize: 16,
                              padding: "6px 10px",
                              borderRadius: 999,
                              letterSpacing: 0.5
                            }}
                          >
                            {formatTimeHHMM(r.reservedFor)}
                          </span>
                        ) : (
                          <span className="badge" style={{ opacity: 0.8 }}>
                            En espera
                          </span>
                        )}
                        <div style={{ fontSize: 16 }}>{r.customerNameSnapshot || r.customer.name}</div>
                      </div>
                      <div className="small">
                        {r.customer.phone} {r.customer.email ? `· ${r.customer.email}` : ""}
                      </div>
                      <div className="small">
                        {r.status} · {r.source === "CALL" && r.createdByRole === "CAJA" ? "CALL" : "LOCAL"}
                        {r.reservedFor ? ` · ${formatDateDDMMYY(r.reservedFor)}` : ""}
                        {(() => {
                          const byField = typeof (r as any).partySize === "number" ? Number((r as any).partySize) : null;
                          const byTables = Array.isArray((r as any).tables) && (r as any).tables.length > 0 ? (r as any).tables.length * 4 : null;
                          const pax = byField ?? byTables;
                          return pax ? (
                            <>
                              {" · "}
                              <b>{pax} pax</b>
                            </>
                          ) : (
                            ""
                          );
                        })()}
                      </div>
                      {r.notes ? (
                        <div
                          style={{
                            marginTop: 8,
                            padding: "8px 10px",
                            borderRadius: 12,
                            background: "rgba(255, 149, 0, 0.08)",
                            border: "1px solid rgba(255, 149, 0, 0.22)",
                            fontWeight: 800
                          }}
                        >
                          {r.notes}
                        </div>
                      ) : null}
                    </div>

                    <div style={{ flex: "0 0 auto", display: "flex", gap: 8, flexWrap: "wrap" }}>
                      {r.status !== "SEATED" ? (
                        <QueueableForm action="/api/reservations/seat">
                          <input type="hidden" name="reservationId" value={r.id} />
                          <input type="hidden" name="tableId" value={selectedTableId ?? ""} />
                          <span className={waDotClass((r as any).waConfirmationStatus) ?? undefined} style={{ marginRight: 8 }} />
                          <button className="btn" type="submit">Sentar</button>
                        </QueueableForm>
                      ) : null}

                      {r.status !== "SEATED" && r.reservedFor && nowMs - r.reservedFor.getTime() >= noShowAfterMs ? (
                        <QueueableForm action="/api/reservations/noshow">
                          <input type="hidden" name="reservationId" value={r.id} />
                          <input type="hidden" name="tableId" value={selectedTableId ?? ""} />
                          <button className="btn secondary" type="submit">
                            No llegó
                          </button>
                        </QueueableForm>
                      ) : null}
                    </div>
                  </div>
                  {r.status !== "SEATED" ? (
                    <details style={{ marginTop: 8 }}>
                      <summary className="small" style={{ cursor: "pointer", fontWeight: 700 }}>
                        Cambiar hora
                      </summary>
                      <QueueableForm action="/api/reservations/reschedule" style={{ marginTop: 8 }}>
                        <input type="hidden" name="reservationId" value={r.id} />
                        <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                          <input
                            className="input"
                            type="date"
                            name="reservedDate"
                            required
                            defaultValue={r.reservedFor ? toInputDateTimeParts(r.reservedFor).date : toInputDateTimeParts(now).date}
                            style={{ flex: "1 1 140px" }}
                          />
                          <input
                            className="input"
                            type="time"
                            name="reservedTime"
                            required
                            defaultValue={r.reservedFor ? toInputDateTimeParts(r.reservedFor).time : toInputDateTimeParts(now).time}
                            style={{ flex: "0 0 110px" }}
                          />
                          <button className="btn secondary" type="submit">
                            Mover
                          </button>
                        </div>
                      </QueueableForm>
                    </details>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>

      <div className="hostess-page-right grid" style={{ gap: 16 }}>
        <div className="card">
        <h3 style={{ marginTop: 0 }}>Pickups (para llevar)</h3>
        <div className="small" style={{ marginBottom: 10 }}>
          Cliente que solo compra y se va — sin reserva, sin mesa. Si espera su pedido puede usar el sofá o una sala de espera.
        </div>
        <QueueableForm action="/api/pickups/open">
          <div className="grid" style={{ gap: 8 }}>
            <input className="input" name="customerName" placeholder="Nombre del cliente" required />
            <input className="input" name="phone" placeholder="Teléfono (opcional)" inputMode="tel" />
            <input className="input" name="note" placeholder="Pedido (opcional): pan, café, comida…" />
            <button className="btn" type="submit">
              Registrar pickup
            </button>
          </div>
        </QueueableForm>
        <div className="grid" style={{ marginTop: 10 }}>
          {openPickups.length === 0 ? <div className="small">Sin pickups activos</div> : null}
          {openPickups.map((p) => (
            <div key={p.id} className="card">
              <div className="row" style={{ justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
                <div>
                  <div className="row" style={{ fontWeight: 800, gap: 10, alignItems: "center" }}>
                    <span className="badge" style={{ opacity: 0.8 }}>
                      {formatTimeHHMM(p.createdAt)}
                    </span>
                    <div style={{ fontSize: 16 }}>{p.customerName}</div>
                  </div>
                  <div className="small">
                    PICKUP{p.phone ? ` · ${p.phone}` : " · sin teléfono"}
                    {p.note ? ` · ${p.note}` : ""}
                  </div>
                </div>
                <QueueableForm action="/api/pickups/close" style={{ flex: "0 0 auto" }}>
                  <input type="hidden" name="pickupId" value={p.id} />
                  <button className="btn secondary" type="submit">
                    Entregado
                  </button>
                </QueueableForm>
              </div>
            </div>
          ))}
        </div>
      </div>

        <div className="card">
        <h3 style={{ marginTop: 0 }}>Lista de espera / Reservas</h3>
        <div className="grid">
          {waiting.length === 0 ? <div className="small">Sin registros</div> : null}
          {waiting.map((r) => (
            <div key={r.id} className="card">
              <div className="row">
                <div>
                  <div className="row" style={{ fontWeight: 800, gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                    {r.reservedFor ? (
                      <span
                        className="badge"
                        style={{
                          fontSize: 16,
                          padding: "6px 10px",
                          borderRadius: 999,
                          letterSpacing: 0.5
                        }}
                      >
                        {formatTimeHHMM(r.reservedFor)}
                      </span>
                    ) : (
                      <span
                        className="badge"
                        style={{
                          fontSize: 13,
                          padding: "6px 10px",
                          borderRadius: 999,
                          opacity: 0.8
                        }}
                      >
                        En espera
                      </span>
                    )}
                    <div style={{ fontSize: 16 }}>{r.customerNameSnapshot || r.customer.name}</div>
                    {Array.isArray(r.tables) && r.tables.length > 0
                      ? r.tables.map((t: any) => (
                          <span key={t.id} className="badge">
                            {displayTableName(t.name)}
                          </span>
                        ))
                      : r.table?.name
                        ? (
                            <span className="badge">{displayTableName(r.table.name)}</span>
                          )
                        : null}
                  </div>
                  <div className="small">
                    {r.customer.phone} {r.customer.email ? `· ${r.customer.email}` : ""}
                  </div>
                  <div className="small">
                    {r.status} · {r.source === "CALL" && r.createdByRole === "CAJA" ? "CALL" : "LOCAL"}
                    {r.reservedFor ? ` · ${formatDateDDMMYY(r.reservedFor)}` : ""}
                    {(() => {
                      const byField = typeof (r as any).partySize === "number" ? Number((r as any).partySize) : null;
                      const byTables = Array.isArray((r as any).tables) && (r as any).tables.length > 0 ? (r as any).tables.length * 4 : null;
                      const pax = byField ?? byTables;
                      return pax ? (
                        <>
                          {" · "}
                          <b>{pax} pax</b>
                        </>
                      ) : (
                        ""
                      );
                    })()}
                  </div>
                  {r.notes ? (
                    <div
                      style={{
                        marginTop: 8,
                        padding: "8px 10px",
                        borderRadius: 12,
                        background: "rgba(255, 149, 0, 0.08)",
                        border: "1px solid rgba(255, 149, 0, 0.22)",
                        fontWeight: 800
                      }}
                    >
                      {r.notes}
                    </div>
                  ) : null}
                </div>
                <div style={{ flex: "0 0 auto", display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {r.status !== "SEATED" ? (
                    <QueueableForm action="/api/reservations/seat">
                      <input type="hidden" name="reservationId" value={r.id} />
                      <select
                        className="input"
                        name="tableId"
                        required
                        defaultValue={r.table?.id ?? ""}
                        style={{ minWidth: 180, borderColor: "rgba(255, 149, 0, 0.55)" }}
                      >
                        {r.table?.id ? (
                          <option value={r.table.id}>
                            {displayTableName(r.table.name)} (asignada)
                          </option>
                        ) : (
                          <option value="" disabled>
                            Selecciona mesa…
                          </option>
                        )}
                        {(() => {
                          const free = sortedSeatOptions(tables, r.table?.id);
                          const ops = free.filter((t) => !isWaitingRoomTableName(t.name));
                          const wait = free.filter((t) => isWaitingRoomTableName(t.name));
                          return (
                            <>
                              {ops.length ? (
                                <optgroup label="Mesas">
                                  {ops.map((t) => (
                                    <option key={t.id} value={t.id}>
                                      {displayTableName(t.name)}
                                    </option>
                                  ))}
                                </optgroup>
                              ) : null}
                              {wait.length ? (
                                <optgroup label="Espera">
                                  {wait.map((t) => (
                                    <option key={t.id} value={t.id}>
                                      {displayTableName(t.name)}
                                    </option>
                                  ))}
                                </optgroup>
                              ) : null}
                            </>
                          );
                        })()}
                      </select>
                      <div className="row" style={{ alignItems: "center", gap: 8, marginTop: 8 }}>
                        <span className={waDotClass((r as any).waConfirmationStatus) ?? undefined} />
                        <button className="btn" type="submit">
                          Sentar
                        </button>
                      </div>
                    </QueueableForm>
                  ) : null}

                  {canDelete ? (
                    <form action="/api/admin/reservations/delete" method="post" style={{ flex: "0 0 auto" }}>
                      <input type="hidden" name="reservationId" value={r.id} />
                      <input type="hidden" name="from" value="hostess" />
                      <button
                        className="btn danger"
                        type="submit"
                        style={{ marginTop: 8 }}
                      >
                        Borrar
                      </button>
                    </form>
                  ) : null}

                  {r.status !== "SEATED" && r.reservedFor && nowMs - r.reservedFor.getTime() >= noShowAfterMs ? (
                    <QueueableForm action="/api/reservations/noshow" style={{ flex: "0 0 auto" }}>
                      <input type="hidden" name="reservationId" value={r.id} />
                      <input type="hidden" name="tableId" value={selectedTableId ?? r.table?.id ?? ""} />
                      <button className="btn secondary" type="submit" style={{ marginTop: 8 }}>
                        No llegó
                      </button>
                    </QueueableForm>
                  ) : null}
                </div>
              </div>
              {r.status !== "SEATED" ? (
                <details style={{ marginTop: 8 }}>
                  <summary className="small" style={{ cursor: "pointer", fontWeight: 700 }}>
                    Cambiar hora
                  </summary>
                  <QueueableForm action="/api/reservations/reschedule" style={{ marginTop: 8 }}>
                    <input type="hidden" name="reservationId" value={r.id} />
                    <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <input
                        className="input"
                        type="date"
                        name="reservedDate"
                        required
                        defaultValue={r.reservedFor ? toInputDateTimeParts(r.reservedFor).date : toInputDateTimeParts(now).date}
                        style={{ flex: "1 1 140px" }}
                      />
                      <input
                        className="input"
                        type="time"
                        name="reservedTime"
                        required
                        defaultValue={r.reservedFor ? toInputDateTimeParts(r.reservedFor).time : toInputDateTimeParts(now).time}
                        style={{ flex: "0 0 110px" }}
                      />
                      <button className="btn secondary" type="submit">
                        Mover
                      </button>
                    </div>
                  </QueueableForm>
                </details>
              ) : null}
            </div>
          ))}
        </div>
      </div>

        <div className="card requires-online">
        <h3 style={{ marginTop: 0 }}>Próximas reservaciones</h3>
        <div className="row" style={{ gap: 8, flexWrap: "wrap", marginBottom: 10 }}>
          <a className="badge" href="/hostess?future=1">
            Mañana
          </a>
          <a className="badge" href="/hostess?future=2">
            Pasado mañana
          </a>
          <a className="badge" href="/hostess?future=next3">
            Próximos 3 días
          </a>
          <a className="badge" href="/hostess?future=next7">
            Próximos 7 días
          </a>
        </div>

        <div className="small" style={{ marginBottom: 10 }}>
          {formatDateDDMMYY(futureStart)}
          {futureKey === "next3" || futureKey === "next7" ? ` — ${formatDateDDMMYY(new Date(futureEndMs - 1))}` : ""}
        </div>

        <div className="grid">
          {upcoming.length === 0 ? <div className="small">Sin reservaciones</div> : null}
          {upcoming.map((r) => (
            <div key={r.id} className="card">
              <div className="row">
                <div>
                  <div className="row" style={{ fontWeight: 800, gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                    {r.reservedFor ? (
                      <span
                        className="badge"
                        style={{
                          fontSize: 16,
                          padding: "6px 10px",
                          borderRadius: 999,
                          letterSpacing: 0.5
                        }}
                      >
                        {formatTimeHHMM(r.reservedFor)}
                      </span>
                    ) : null}
                    <div style={{ fontSize: 16 }}>{r.customerNameSnapshot || r.customer.name}</div>
                    {Array.isArray(r.tables) && r.tables.length > 0
                      ? r.tables.map((t: any) => (
                          <span key={t.id} className="badge">
                            {displayTableName(t.name)}
                          </span>
                        ))
                      : r.table?.name
                        ? (
                            <span className="badge">{displayTableName(r.table.name)}</span>
                          )
                        : null}
                  </div>
                  <div className="small">
                    {r.customer.phone} {r.customer.email ? `· ${r.customer.email}` : ""}
                  </div>
                  <div className="small">
                    {r.status} · {r.source === "CALL" && r.createdByRole === "CAJA" ? "CALL" : "LOCAL"} ·
                    {r.reservedFor ? ` ${formatDateDDMMYY(r.reservedFor)}` : ""}
                    {(() => {
                      const byField = typeof (r as any).partySize === "number" ? Number((r as any).partySize) : null;
                      const byTables = Array.isArray((r as any).tables) && (r as any).tables.length > 0 ? (r as any).tables.length * 4 : null;
                      const pax = byField ?? byTables;
                      return pax ? (
                        <>
                          {" · "}
                          <b>{pax} pax</b>
                        </>
                      ) : (
                        ""
                      );
                    })()}
                  </div>
                  {r.notes ? (
                    <div
                      style={{
                        marginTop: 8,
                        padding: "8px 10px",
                        borderRadius: 12,
                        background: "rgba(255, 149, 0, 0.08)",
                        border: "1px solid rgba(255, 149, 0, 0.22)",
                        fontWeight: 800
                      }}
                    >
                      {r.notes}
                    </div>
                  ) : null}
                </div>
              </div>
              {r.status !== "SEATED" ? (
                <details style={{ marginTop: 8 }}>
                  <summary className="small" style={{ cursor: "pointer", fontWeight: 700 }}>
                    Cambiar hora
                  </summary>
                  <QueueableForm action="/api/reservations/reschedule" style={{ marginTop: 8 }}>
                    <input type="hidden" name="reservationId" value={r.id} />
                    <div className="row" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
                      <input
                        className="input"
                        type="date"
                        name="reservedDate"
                        required
                        defaultValue={r.reservedFor ? toInputDateTimeParts(r.reservedFor).date : toInputDateTimeParts(now).date}
                        style={{ flex: "1 1 140px" }}
                      />
                      <input
                        className="input"
                        type="time"
                        name="reservedTime"
                        required
                        defaultValue={r.reservedFor ? toInputDateTimeParts(r.reservedFor).time : toInputDateTimeParts(now).time}
                        style={{ flex: "0 0 110px" }}
                      />
                      <button className="btn secondary" type="submit">
                        Mover
                      </button>
                    </div>
                  </QueueableForm>
                </details>
              ) : null}
            </div>
          ))}
        </div>
      </div>
      </div>
      <div className="small" style={{ textAlign: "center", padding: "6px 0 22px", opacity: 0.7 }}>
        <a href="/aviso.html" style={{ margin: "0 10px" }}>
          Aviso de privacidad
        </a>
        <a href="/terms.html" style={{ margin: "0 10px" }}>
          Términos y condiciones
        </a>
      </div>
    </div>
  );
}
