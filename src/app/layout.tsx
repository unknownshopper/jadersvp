import type { Metadata, Viewport } from "next";
import "./globals.css";
import LogoutButton from "./LogoutButton";
import { getSessionUser } from "@/lib/serverAuth";
import BodyPageTag from "./BodyPageTag";

const appBaseUrl = process.env.APP_BASE_URL
  ? new URL(process.env.APP_BASE_URL)
  : new URL("https://cafejadersvp--cafejadersvp.us-central1.hosted.app");

export const viewport: Viewport = {
  themeColor: "#047734"
};

export const metadata: Metadata = {
  title: "Café Jade — Reservas",
  description: "Sistema de reservas y mesas",
  metadataBase: appBaseUrl,
  manifest: "/manifest.webmanifest",
  icons: {
    icon: "/icons/icon-192.png",
    apple: "/icons/apple-touch-icon.png"
  },
  appleWebApp: {
    capable: true,
    title: "Café Jade",
    statusBarStyle: "black-translucent"
  },
  openGraph: {
    title: "Café Jade — Reservas",
    description: "Sistema de reservas y mesas",
    url: "/",
    siteName: "Café Jade",
    locale: "es_MX",
    type: "website",
    images: [
      {
        url: "/logo.jpg",
        width: 1200,
        height: 630,
        alt: "Café Jade"
      }
    ]
  },
  twitter: {
    card: "summary_large_image",
    title: "Café Jade — Reservas",
    description: "Sistema de reservas y mesas",
    images: ["/logo.jpg"]
  }
};

export default async function RootLayout({
  children
}: Readonly<{ children: React.ReactNode }>) {
  const user = await getSessionUser();
  const who = user?.email ? String(user.email) : "";

  return (
    <html lang="es">
      <body>
        <BodyPageTag />
        <div className="topbar">
          <div className="topbar-inner">
            <div className="row" style={{ gap: 12 }}>
              <img
                src="/logo.jpg"
                alt="Café Jade"
                width={44}
                height={44}
                style={{ borderRadius: 12, objectFit: "contain", background: "#0b1220" }}
              />
              <div>
                <div style={{ fontWeight: 800, whiteSpace: "nowrap" }}>Café Jade</div>
                <div className="small">Reservas y Mesas</div>
              </div>
            </div>
            <div className="nav">
              {user ? (
                <span className="badge" style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                  <span aria-hidden style={{ fontSize: 14 }}>📌</span>
                  <span style={{ fontWeight: 800 }}>{user.role}</span>
                  {who ? <span style={{ opacity: 0.9 }}>{who}</span> : null}
                </span>
              ) : (
                <a className="badge" href="/login">
                  Login
                </a>
              )}

              {user?.role === "HOSTESS" || user?.role === "ADMIN" || user?.role === "DIRECTOR" ? (
                <a className="badge" href="/hostess">
                  Hostess
                </a>
              ) : null}

              {user?.role === "ADMIN" || user?.role === "DIRECTOR" ? (
                <a className="badge" href="/admin">
                  Admin
                </a>
              ) : null}

              {user?.role === "ADMIN" || user?.role === "DIRECTOR" ? (
                <a className="badge" href="/cdb.html">
                  Data
                </a>
              ) : null}

              {user?.role === "ADMIN" || user?.role === "DIRECTOR" ? (
                <a className="badge" href="/admin/calendario">
                  Cal
                </a>
              ) : null}

              {user?.role === "ADMIN" || user?.role === "DIRECTOR" ? (
                <a className="badge" href="/admin/encuestas">
                  Visor
                </a>
              ) : null}
              {user?.role === "ADMIN" ? (
                <>
                  <a className="badge" href="/admin/encuesta">
                    Encuesta
                  </a>
                  <a className="badge" href="/admin/encuestas-pendientes">
                    Pendientes
                  </a>
                </>
              ) : null}

              {user ? <LogoutButton /> : null}
            </div>
          </div>
        </div>
        <div className="container">
          {children}
          <div className="row" style={{ justifyContent: "center", marginTop: 22, paddingBottom: 14 }}>
            <div className="row" style={{ gap: 8 }}>
              <div className="small">Powered by</div>
              <img
                src="/tus.jpg"
                alt="The Unknown Shopper"
                width={130}
                height={36}
                style={{ borderRadius: 10, objectFit: "contain", background: "#ffffff" }}
              />
            </div>
          </div>
        </div>

        <script
          dangerouslySetInnerHTML={{
            __html: `(() => {
  const KEY = '__scrollY';
  const save = () => {
    try { sessionStorage.setItem(KEY, String(window.scrollY || 0)); } catch {}
  };
  const restore = () => {
    try {
      const v = sessionStorage.getItem(KEY);
      if (v == null) return;
      const y = Number(v);
      if (!Number.isFinite(y)) return;
      requestAnimationFrame(() => window.scrollTo({ top: y, left: 0, behavior: 'instant' }));
    } catch {}
  };

  window.addEventListener('beforeunload', save);
  document.addEventListener('submit', save, true);
  document.addEventListener('click', (e) => {
    const t = e.target;
    if (!(t instanceof Element)) return;
    const a = t.closest('a');
    if (!a) return;
    const href = a.getAttribute('href') || '';
    if (!href) return;
    save();
  }, true);

  // Bloquea pull-to-refresh (iOS Safari no soporta overscroll-behavior).
  let touchStartY = null;
  document.addEventListener('touchstart', (e) => {
    touchStartY = e.touches && e.touches.length ? e.touches[0].clientY : null;
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (touchStartY == null) return;
    const y = e.touches && e.touches.length ? e.touches[0].clientY : null;
    if (y == null || y <= touchStartY) return;
    // Gesto hacia abajo: solo bloquear si ni la página ni el contenedor tocado pueden subir.
    if (window.scrollY > 0) return;
    let el = e.target instanceof Element ? e.target : null;
    while (el && el !== document.body && el !== document.documentElement) {
      if (el.scrollTop > 0) return;
      el = el.parentElement;
    }
    e.preventDefault();
  }, { passive: false });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', restore);
  } else {
    restore();
  }

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }
})();`
          }}
        />
      </body>
    </html>
  );
}
