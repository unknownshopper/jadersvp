import { requireRole } from "@/lib/serverAuth";
import { redirect } from "next/navigation";
import { listReservationsInRange, listTables } from "@/lib/firestore";
import { displayTableName } from "@/lib/floorplan";
import { formatTimeHHMM, localDayKey, localWeekday, parseLocalDateTime } from "@/lib/dateFormat";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const STATUS_LABEL: Record<string, string> = {
  RESERVED: "Reservada",
  WAITING: "En espera",
  OFFERED: "Ofrecida",
  WAITLIST: "Lista",
  SEATED: "Sentada",
  COMPLETED: "Completada",
  CANCELLED: "Cancelada",
  NO_SHOW: "No-show"
};

const STATUS_COLOR: Record<string, string> = {
  RESERVED: "#3b82f6",
  WAITING: "#3b82f6",
  OFFERED: "#3b82f6",
  WAITLIST: "#a855f7",
  SEATED: "#f59e0b",
  COMPLETED: "#22c55e",
  CANCELLED: "#6b7280",
  NO_SHOW: "#ef4444"
};

function monthParts(m: string | undefined): { y: number; mo: number } {
  const nowKey = localDayKey(Date.now());
  const s = (m && /^\d{4}-\d{2}$/.test(m) ? m : nowKey.slice(0, 7))!;
  const [y, mo] = s.split("-").map(Number);
  return { y, mo };
}

export default async function CalendarPage({
  searchParams
}: {
  searchParams?: { m?: string; d?: string };
}) {
  try {
    await requireRole(["ADMIN", "DIRECTOR"]);
  } catch {
    redirect("/login");
  }

  const { y, mo } = monthParts(searchParams?.m);
  const monthStart = parseLocalDateTime(`${y}-${String(mo).padStart(2, "0")}-01 00:00`)!.getTime();
  const nextY = mo === 12 ? y + 1 : y;
  const nextMo = mo === 12 ? 1 : mo + 1;
  const monthEnd = parseLocalDateTime(`${nextY}-${String(nextMo).padStart(2, "0")}-01 00:00`)!.getTime();
  const prevY = mo === 1 ? y - 1 : y;
  const prevMo = mo === 1 ? 12 : mo - 1;

  // Grid: Monday-start weeks covering the month (plus edge days).
  const firstWeekday = (localWeekday(monthStart) + 6) % 7; // Mon=0
  const daysInMonth = Math.round((monthEnd - monthStart) / 86400000) - 1;
  const totalCells = Math.ceil((firstWeekday + daysInMonth + 1) / 7) * 7;
  const gridStart = monthStart - firstWeekday * 86400000;
  const gridEnd = gridStart + totalCells * 86400000;

  const [reservations, tables] = await Promise.all([
    listReservationsInRange({ fromMs: gridStart, toMs: gridEnd }),
    listTables()
  ]);

  const tableName = new Map(tables.map((t: any) => [String(t.id), displayTableName(t.name)]));

  const byDay = new Map<string, any[]>();
  for (const r of reservations) {
    if (typeof (r as any).reservedFor !== "number") continue;
    const key = localDayKey((r as any).reservedFor);
    if (!byDay.has(key)) byDay.set(key, []);
    byDay.get(key)!.push(r);
  }

  const monthRes = reservations.filter((r) => {
    const rf = (r as any).reservedFor;
    return typeof rf === "number" && rf >= monthStart && rf < monthEnd;
  });
  const statusCount = new Map<string, number>();
  for (const r of monthRes) {
    const s = String((r as any).status ?? "?");
    statusCount.set(s, (statusCount.get(s) ?? 0) + 1);
  }

  const monthLabel = new Intl.DateTimeFormat("es-MX", { month: "long", year: "numeric" }).format(
    new Date(monthStart + 12 * 3600000)
  );
  const todayKey = localDayKey(Date.now());
  const selDay = searchParams?.d && /^\d{4}-\d{2}-\d{2}$/.test(searchParams.d) ? searchParams.d : null;
  const dayRes = selDay
    ? (byDay.get(selDay) ?? []).slice().sort((a, b) => Number((a as any).reservedFor) - Number((b as any).reservedFor))
    : [];

  const cell = (
    key: string,
    dayNum: number,
    inMonth: boolean
  ) => {
    const list = byDay.get(key) ?? [];
    const isToday = key === todayKey;
    const isSel = key === selDay;
    const noShow = list.filter((r) => String((r as any).status) === "NO_SHOW").length;
    return (
      <a
        key={key}
        href={`/admin/calendario?m=${y}-${String(mo).padStart(2, "0")}&d=${key}`}
        style={{
          display: "block",
          minHeight: 64,
          padding: "6px 8px",
          borderRadius: 10,
          textDecoration: "none",
          color: "inherit",
          border: isSel ? "2px solid var(--accent, #3b82f6)" : isToday ? "2px solid rgba(34,197,94,0.6)" : "1px solid rgba(0,0,0,0.08)",
          background: isSel ? "rgba(59,130,246,0.08)" : inMonth ? "rgba(255,255,255,0.55)" : "transparent",
          opacity: inMonth ? 1 : 0.35
        }}
      >
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <span style={{ fontWeight: isToday ? 900 : 600, fontSize: 13 }}>{dayNum}</span>
          {list.length ? (
            <span className="badge" style={{ fontSize: 12, fontWeight: 800 }}>
              {list.length}
            </span>
          ) : null}
        </div>
        {list.length ? (
          <div className="small" style={{ marginTop: 4, opacity: 0.85 }}>
            {noShow ? <span style={{ color: "#ef4444", fontWeight: 700 }}>{noShow} no-show</span> : null}
          </div>
        ) : null}
      </a>
    );
  };

  return (
    <div className="grid" style={{ gap: 16 }}>
      <div className="card">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
          <a className="badge" href={`/admin/calendario?m=${prevY}-${String(prevMo).padStart(2, "0")}`}>
            ← {new Intl.DateTimeFormat("es-MX", { month: "short" }).format(new Date(Date.UTC(prevY, prevMo - 1, 15)))}
          </a>
          <h3 style={{ margin: 0, textTransform: "capitalize" }}>{monthLabel}</h3>
          <a className="badge" href={`/admin/calendario?m=${nextY}-${String(nextMo).padStart(2, "0")}`}>
            {new Intl.DateTimeFormat("es-MX", { month: "short" }).format(new Date(Date.UTC(nextY, nextMo - 1, 15)))} →
          </a>
        </div>

        <div className="row" style={{ gap: 12, flexWrap: "wrap", marginTop: 10 }}>
          <span className="small">
            <b>{monthRes.length}</b> reservas
          </span>
          {Array.from(statusCount.entries())
            .sort((a, b) => b[1] - a[1])
            .map(([s, n]) => (
              <span key={s} className="small" style={{ color: STATUS_COLOR[s] ?? "inherit", fontWeight: 700 }}>
                {STATUS_LABEL[s] ?? s} {n}
              </span>
            ))}
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(7, 1fr)",
            gap: 4,
            marginTop: 12
          }}
        >
          {["L", "M", "X", "J", "V", "S", "D"].map((d, i) => (
            <div key={i} className="small" style={{ textAlign: "center", fontWeight: 800, opacity: 0.6, paddingBottom: 4 }}>
              {d}
            </div>
          ))}
          {Array.from({ length: totalCells }, (_, i) => {
            const ms = gridStart + i * 86400000;
            const key = localDayKey(ms);
            const inMonth = ms >= monthStart && ms < monthEnd;
            const dayNum = Number(key.slice(8, 10));
            return cell(key, dayNum, inMonth);
          })}
        </div>
      </div>

      {selDay ? (
        <div className="card">
          <h3 style={{ marginTop: 0 }}>
            {new Intl.DateTimeFormat("es-MX", { weekday: "long", day: "numeric", month: "long" }).format(
              new Date(parseLocalDateTime(`${selDay} 12:00`)!.getTime())
            )}{" "}
            · {dayRes.length} reserva{dayRes.length === 1 ? "" : "s"}
          </h3>
          {dayRes.length === 0 ? <div className="small">Sin reservas ese día.</div> : null}
          <div className="grid" style={{ marginTop: 8 }}>
            {dayRes.map((r: any) => {
              const tids: string[] = Array.isArray(r.tableIds) ? r.tableIds : r.tableId ? [r.tableId] : [];
              const s = String(r.status ?? "?");
              return (
                <div key={r.id} className="row" style={{ justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  <div className="row" style={{ gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                    <span className="badge" style={{ fontWeight: 800 }}>
                      {formatTimeHHMM(r.reservedFor)}
                    </span>
                    <b>{r.customerNameSnapshot ?? "?"}</b>
                    {tids.length ? (
                      <span className="small">
                        {tids.map((id) => tableName.get(String(id)) ?? `#${id}`).join(" + ")}
                      </span>
                    ) : (
                      <span className="small" style={{ opacity: 0.7 }}>sin mesa</span>
                    )}
                    {r.partySize ? <span className="small">{r.partySize} pax</span> : null}
                  </div>
                  <span className="badge" style={{ color: STATUS_COLOR[s] ?? "inherit", fontWeight: 700 }}>
                    {STATUS_LABEL[s] ?? s}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      ) : null}
    </div>
  );
}
