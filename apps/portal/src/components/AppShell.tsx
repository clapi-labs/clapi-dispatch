"use client";

import { Activity, Bell, BellOff, BellRing, Bot, ChartColumn, CirclePause, CirclePlay, FlaskConical, LayoutGrid, LogOut, MapPin, MapPinned, MessagesSquare, Store, Tags, Timer, Undo2, Users, Wallet, type LucideIcon } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import logotipo from "@/assets/logotipo-clapi.svg";
import { ConfirmDialog } from "@/components/Modal";
import { useTrips } from "@/components/TripsProvider";
import { BRAND } from "@/lib/brand";
import { setBusinessPaused, useBusiness } from "@/lib/business";
import { getPushStatus, type PushStatus } from "@/lib/push";

/** `desktopOnly`: no va en la barra del celular. */
type NavItem = { href: string; label: string; short: string; icon: LucideIcon; desktopOnly?: boolean };

// De lo que más se usa en el día a lo que se toca de vez en cuando (configuración al final).
const NAV: NavItem[] = [
  { href: "/viajes", label: "Viajes", short: "Viajes", icon: LayoutGrid },
  { href: "/conversaciones", label: "Conversaciones", short: "Chats", icon: MessagesSquare },
  { href: "/flota", label: "Flota", short: "Flota", icon: Users },
  { href: "/pendientes", label: "Pendientes", short: "Pendientes", icon: Undo2 },
  { href: "/direcciones", label: "Direcciones", short: "Direcciones", icon: MapPin },
  { href: "/arqueo", label: "Finanzas", short: "Finanzas", icon: Wallet },
  { href: "/restaurantes", label: "Restaurantes", short: "Restaurantes", icon: Store },
  { href: "/tarifas", label: "Tarifas", short: "Tarifas", icon: Tags },
  // El mapa de zonas de servicio: se dibuja con el mouse o con el dedo.
  { href: "/zonas", label: "Zonas", short: "Zonas", icon: MapPinned },
];

/** `round` es la de la cabecera del celular: un avatar circular al lado de la campana. */
function ClientLogo({ round }: { round?: boolean }) {
  const box = round ? "h-9 w-9 rounded-full" : "h-8 w-8 rounded-xl";
  if (BRAND.client.logo) {
    // Un PNG pequeño servido tal cual: no vale la pena el optimizador de imágenes.
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={BRAND.client.logo} alt={BRAND.client.name} className={`${round ? "h-9 w-9" : "h-8 w-8"} shrink-0 rounded-full object-contain`} />;
  }
  return (
    <span className={`flex shrink-0 items-center justify-center bg-client text-xs font-extrabold tracking-tight text-white ${box}`}>
      {BRAND.client.initials}
    </span>
  );
}

/** El logotipo oficial (blanco con el punto amarillo, hecho para fondo oscuro)
 *  con el nombre del producto debajo. `sm` es el de la cabecera del celular. */
function PlatformLogo({ size = "md" }: { size?: "md" | "sm" }) {
  const md = size === "md";
  return (
    <div className="shrink-0">
      <Image src={logotipo} alt={BRAND.platform.name} loading="eager" className={`w-auto ${md ? "h-8" : "h-6"}`} />
      <p className={`ml-0.5 font-semibold uppercase leading-none tracking-[0.2em] text-white/50 ${md ? "mt-1.5 text-[10px]" : "mt-1 text-[9px]"}`}>
        {BRAND.platform.product}
      </p>
    </div>
  );
}

/** Vive siempre sobre el azul noche del cascarón. `compact` deja solo la
 *  campana en pantallas angostas: en la cabecera del celular no cabe el texto.
 *  `iconOnly`: solo la campana, también en escritorio (la fila del riel). */
function SoundButton({ compact, iconOnly }: { compact?: boolean; iconOnly?: boolean }) {
  const { soundOn, setSoundOn } = useTrips();
  const Icon = soundOn ? Bell : BellOff;
  const label = soundOn ? "Alertas sonoras activas: toca para silenciar" : "Alertas silenciadas: toca para activarlas";
  return (
    <button
      type="button"
      onClick={() => setSoundOn(!soundOn)}
      aria-label={label}
      title={label}
      className={`ease-ui flex h-10 shrink-0 items-center gap-2 rounded-xl text-xs font-medium focus-visible:outline-gold ${
        iconOnly ? "w-10 justify-center" : compact ? "w-10 justify-center sm:w-auto sm:px-3" : "px-3"
      } ${soundOn ? "bg-white/10 text-white hover:bg-white/15" : "bg-white/5 text-white/50 hover:bg-white/10"}`}
    >
      <Icon size={16} />
      {!iconOnly && <span className={compact ? "hidden sm:inline" : ""}>{soundOn ? "Alertas activas" : "Silenciado"}</span>}
    </button>
  );
}

/** El estado del bot, siempre a la vista: "En vivo" mientras el portal le llega
 *  al servidor. En el celular se va el robot para que quepa al lado de la campana. */
function LiveStatus({ compact, grow }: { compact?: boolean; grow?: boolean }) {
  const { online } = useTrips();
  return (
    <span
      role="status"
      className={`flex h-10 items-center gap-2 rounded-xl text-xs font-semibold text-white ${grow ? "min-w-0 flex-1" : "shrink-0"} ${compact ? "px-2.5" : "px-3"} ${
        online ? "bg-white/10" : "bg-danger/30"
      }`}
    >
      <Bot size={16} className={compact ? "hidden sm:block" : ""} />
      <span className="truncate">{online ? "En vivo" : "Sin conexión"}</span>
      <span className={`h-2 w-2 shrink-0 rounded-full ${online ? "bg-ok" : "bg-danger"}`} />
    </span>
  );
}

/**
 * El cliente: al pie del riel, o su insignia en la cabecera del celular.
 * "Cerrar sesión" aparece al pasar el cursor o al tocarlo.
 */
function ClientMenu({ variant }: { variant: "rail" | "header" }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const rail = variant === "rail";
  const router = useRouter();
  // Si las alertas al celular están activas en este equipo: se mira al abrir el menú.
  const [push, setPush] = useState<PushStatus | null>(null);
  useEffect(() => {
    if (!open) return;
    let alive = true;
    getPushStatus()
      .then((s) => alive && setPush(s))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [open]);

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => null);
    router.replace("/login");
    router.refresh();
  }

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", away);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", esc);
    };
  }, [open]);

  // Solo el mouse abre y cierra al pasar: en táctil el toque haría las dos cosas a la vez.
  const hover = (next: boolean) => (e: React.PointerEvent) => {
    if (e.pointerType === "mouse") setOpen(next);
  };

  return (
    <div ref={box} className="relative" onPointerEnter={hover(true)} onPointerLeave={hover(false)}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={
          rail
            ? "ease-ui flex w-full items-center gap-3 rounded-2xl bg-white/5 p-2.5 text-left focus-visible:outline-gold can-hover:hover:bg-white/10"
            : "flex items-center gap-2 rounded-full focus-visible:outline-gold"
        }
      >
        {rail ? (
          <>
            <ClientLogo />
            <span className="min-w-0 truncate text-sm font-semibold">{BRAND.client.name}</span>
          </>
        ) : (
          <>
            {/* En celular solo va la insignia: el nombre se lee desde tableta. */}
            <span className="sr-only truncate text-sm font-semibold md:not-sr-only">{BRAND.client.name}</span>
            <ClientLogo round />
          </>
        )}
      </button>

      {open && (
        // Relleno y no margen entre el botón y el menú: el cursor cruza sin que el menú se cierre.
        // En el riel sale hacia arriba, alineado a la izquierda y con su propio ancho:
        // el riel es angosto y el texto de las alertas no cabía.
        <div className={`absolute z-50 w-72 ${rail ? "bottom-full left-0 pb-2" : "right-0 top-full pt-2"}`}>
          <div role="menu" className="rounded-2xl bg-surface p-1.5 text-ink shadow-xl ring-1 ring-line">
            <p className="truncate border-b border-line px-3 pb-2 pt-1.5 text-xs font-semibold text-ink-3">{BRAND.client.name}</p>
            <Link
              href="/alertas"
              role="menuitem"
              onClick={() => setOpen(false)}
              className="ease-ui mt-1 flex h-10 w-full items-center gap-2.5 rounded-xl px-3 text-sm font-medium text-ink can-hover:hover:bg-sunken"
            >
              <BellRing size={16} className="shrink-0" />
              <span className="min-w-0 flex-1 truncate">Alertas al celular</span>
              {push && (
                <span className={`shrink-0 rounded-md bg-sunken px-1.5 py-0.5 text-[11px] font-semibold ${push === "on" ? "text-ok" : push === "denied" ? "text-danger" : "text-ink-3"}`}>
                  {push === "on" ? "Activas" : push === "denied" ? "Bloqueadas" : "Apagadas"}
                </span>
              )}
            </Link>
            <button
              type="button"
              role="menuitem"
              onClick={logout}
              className="ease-ui flex h-10 w-full items-center gap-2.5 rounded-xl px-3 text-sm font-medium text-danger can-hover:hover:bg-danger/10"
            >
              <LogOut size={16} /> Cerrar sesión
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** La burbuja amarilla de una sección: cuántas cosas esperan a alguien. */
function badgeFor(href: string, pending: number, needsHelp: number, addresses = 0) {
  if (href === "/viajes") return pending;
  if (href === "/conversaciones") return needsHelp;
  if (href === "/direcciones") return addresses;
  return 0;
}

export const ADDRESS_REVIEWS_EVENT = "address-reviews-changed";

/** Cuántas direcciones esperan a la central: se pregunta cada minuto y al cambiar de sección. */
function useAddressReviews(pathname: string) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetch("/api/direcciones?count=1", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => !cancelled && d && setCount(Number(d.count) || 0))
        .catch(() => {});
    void load();
    const timer = setInterval(load, 60_000);
    // «Direcciones» avisa cuando la central resuelve una.
    window.addEventListener(ADDRESS_REVIEWS_EVENT, load);
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener(ADDRESS_REVIEWS_EVENT, load);
    };
  }, [pathname]);
  return count;
}

/**
 * Pausa general (lluvia, por ejemplo): el bot deja de responder y no entran
 * pedidos nuevos; lo que ya está en la calle sigue. Pausar pide confirmar;
 * reanudar no, porque es volver a lo normal.
 */
function PauseButton({ compact }: { compact?: boolean }) {
  const { paused } = useBusiness();
  const [confirming, setConfirming] = useState(false);

  return (
    <>
    <button
      type="button"
      onClick={() => (paused ? setBusinessPaused(false) : setConfirming(true))}
      aria-label={paused ? "Reanudar la operación" : "Pausar la operación"}
      title={paused ? "Reanudar la operación" : "Pausar la operación"}
      className={`ease-ui flex h-10 shrink-0 items-center gap-2 rounded-xl text-xs font-semibold text-white focus-visible:outline-gold ${
        compact ? "w-10 justify-center" : "px-3"
      } ${paused ? "bg-ok" : "bg-white/10 hover:bg-white/15"}`}
    >
      {paused ? <CirclePlay size={16} /> : <CirclePause size={16} />}
      {!compact && (paused ? "Reanudar operación" : "Pausar operación")}
    </button>
    {confirming && (
      <ConfirmDialog
        title="¿Pausar toda la operación?"
        points={["El bot deja de responder y no entran pedidos nuevos.", "Lo que ya está en la calle sigue su curso."]}
        confirmLabel="Sí, pausar"
        onConfirm={() => setBusinessPaused(true)}
        onClose={() => setConfirming(false)}
      />
    )}
    </>
  );
}

/** La franja que avisa, en todas las pantallas, que la operación está en pausa. */
function PausedBanner() {
  const { paused, pausedAt } = useBusiness();
  if (!paused) return null;
  const since = pausedAt ? new Date(pausedAt).toLocaleTimeString("es-CO", { hour: "2-digit", hourCycle: "h23", minute: "2-digit" }) : null;
  return (
    <div role="status" className="flex items-center gap-2 bg-danger px-4 py-2 text-xs font-semibold text-white">
      <CirclePause size={15} className="shrink-0" />
      <span className="min-w-0 flex-1">
        Operación en pausa{since && ` desde las ${since}`}: el bot no responde y no entran pedidos nuevos. Lo que está en curso sigue.
      </span>
      <button type="button" onClick={() => setBusinessPaused(false)} className="shrink-0 rounded-lg bg-white/20 px-2.5 py-1 hover:bg-white/30">
        Reanudar
      </button>
    </div>
  );
}

export function AppShell({
  children,
  simulator = false,
  admin = false,
  dev = false,
}: {
  children: React.ReactNode;
  simulator?: boolean;
  admin?: boolean;
  /** Desarrolladores (`isUserAdmin`): ven «Tiempos», lo prometido contra lo real (#163), y «Costos» (#154). */
  dev?: boolean;
}) {
  const pathname = usePathname();
  // El simulador de staging solo aparece con SIMULATOR_ENABLED; «Salud del
  // sistema» y «Costos», solo a los administradores (lib/admin.ts).
  const nav: NavItem[] = [
    ...NAV,
    ...(dev ? [{ href: "/costos", label: "Costos", short: "Costos", icon: ChartColumn }] : []),
    ...(admin ? [{ href: "/salud", label: "Salud del sistema", short: "Salud", icon: Activity, desktopOnly: true }] : []),
    ...(dev ? [{ href: "/tiempos", label: "Tiempos", short: "Tiempos", icon: Timer, desktopOnly: true }] : []),
    ...(simulator ? [{ href: "/simulador", label: "Simulador", short: "Simulador", icon: FlaskConical, desktopOnly: true }] : []),
  ];
  const { trips, needsHelp } = useTrips();
  const pending = trips.filter((t) => t.status === "pending").length;
  const addressReviews = useAddressReviews(pathname);

  return (
    <div className="flex h-full">
      {/* Escritorio: riel lateral, el cascarón CLAPI. */}
      {/* La lista se desplaza por dentro si no cabe: así nunca se monta sobre el bloque de abajo. */}
      <aside className="hidden h-full w-64 shrink-0 flex-col bg-clapi-deep px-5 py-6 text-white lg:flex">
        <div className="mb-8 shrink-0 px-1">
          <PlatformLogo />
        </div>

        <nav className="no-scrollbar -mx-1 flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-1">
          {nav.map(({ href, label, icon: Icon }) => {
            const active = pathname?.startsWith(href);
            const badge = badgeFor(href, pending, needsHelp, addressReviews);
            return (
              <Link
                key={href}
                href={href}
                className={`ease-ui flex h-11 shrink-0 items-center gap-3 rounded-xl px-3 text-sm font-medium focus-visible:outline-gold ${
                  active ? "bg-clapi text-white" : "text-white/60 hover:bg-white/5 hover:text-white"
                }`}
              >
                <Icon size={18} />
                {label}
                {badge > 0 && <span className="ml-auto rounded-full bg-gold px-2 py-0.5 text-[11px] font-bold text-clapi-deep">{badge}</span>}
              </Link>
            );
          })}
        </nav>

        {/* Abajo, siempre a la vista: en una fila el estado del bot, pausar y las
            alertas sonoras; al pie, el cliente (con "Cerrar sesión"). */}
        <div className="mt-4 flex shrink-0 flex-col gap-2 border-t border-white/10 pt-4">
          <div className="flex items-center gap-2">
            <LiveStatus grow />
            <PauseButton compact />
            <SoundButton iconOnly />
          </div>
          <ClientMenu variant="rail" />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Celular y tablet: cabecera compacta, en el mismo azul noche del riel. A la
            izquierda CLAPI; a la derecha el estado del bot, la campana y, al final, el cliente. */}
        <header className="flex items-center justify-between gap-3 bg-clapi-deep px-4 pb-3 pt-[calc(env(safe-area-inset-top)+0.75rem)] text-white lg:hidden">
          <PlatformLogo size="sm" />
          <div className="flex min-w-0 items-center gap-2">
            <LiveStatus compact />
            <PauseButton compact />
            <SoundButton compact />
            <ClientMenu variant="header" />
          </div>
        </header>

        <PausedBanner />
        <main className="no-scrollbar min-h-0 flex-1 overflow-y-auto pb-tabbar lg:pb-0">{children}</main>

        {/* Celular y tablet: barra de navegación abajo, al alcance del pulgar. Es el riel
            del escritorio acostado: azul noche, y la sección activa en su cápsula violeta.
            Se ven cinco, del mismo tamaño de siempre; las demás aparecen al deslizar. */}
        <nav className="no-scrollbar fixed inset-x-0 bottom-0 z-40 flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain bg-clapi-deep/95 pb-[env(safe-area-inset-bottom)] text-white backdrop-blur lg:hidden">
          {nav.filter((item) => !item.desktopOnly).map(({ href, short, icon: Icon }) => {
            const active = pathname?.startsWith(href);
            const badge = badgeFor(href, pending, needsHelp, addressReviews);
            return (
              <Link
                key={href}
                href={href}
                ref={active ? (el) => el?.scrollIntoView({ block: "nearest", inline: "nearest" }) : undefined}
                className={`flex h-16 w-[22.5%] shrink-0 snap-start flex-col items-center justify-center gap-1 text-[10px] font-medium focus-visible:outline-gold xs:w-1/5 xs:text-[11px] ${
                  active ? "text-white" : "text-white/60"
                }`}
              >
                <span className={`ease-ui relative flex h-8 w-14 items-center justify-center rounded-full ${active ? "bg-clapi" : ""}`}>
                  <Icon size={20} strokeWidth={active ? 2.4 : 2} />
                  {badge > 0 && (
                    <span className="absolute -top-1 right-0 min-w-[18px] rounded-full bg-gold px-1 text-center text-[10px] font-bold leading-[18px] text-clapi-deep">
                      {badge}
                    </span>
                  )}
                </span>
                <span className="max-w-full truncate px-0.5">{short}</span>
              </Link>
            );
          })}
        </nav>
      </div>
    </div>
  );
}
