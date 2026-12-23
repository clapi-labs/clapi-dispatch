"use client";

import { History, Route, ShoppingBag, User, Wallet } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/m", label: "Pedidos", icon: ShoppingBag },
  { href: "/m/ruta", label: "Ruta", icon: Route },
  { href: "/m/historial", label: "Historial", icon: History },
  { href: "/m/finanzas", label: "Finanzas", icon: Wallet },
  { href: "/m/perfil", label: "Perfil", icon: User },
] as const;

/** Barra inferior oscura y compacta (5 pestañas, altura reducida para cero scroll). */
export function TabBar() {
  const pathname = usePathname();
  return (
    <nav
      className="flex shrink-0 items-center border-t border-white/10 bg-clapi-deep px-1.5 pt-1 pb-[calc(0.3rem+env(safe-area-inset-bottom))]"
      aria-label="Secciones"
    >
      {TABS.map(({ href, label, icon: Icon }) => {
        const active = href === "/m" ? pathname === "/m" : pathname.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={`ease-ui flex flex-1 flex-col items-center gap-0.5 rounded-lg py-0.5 text-[10px] font-semibold focus-visible:outline-gold ${
              active ? "text-white" : "text-white/50 hover:text-white/80"
            }`}
          >
            <span
              className={`ease-ui flex h-6 w-10 items-center justify-center rounded-full ${
                active ? "bg-clapi text-white shadow-[0_2px_8px_rgb(83_44_225/0.45)]" : "bg-transparent"
              }`}
            >
              <Icon size={17} strokeWidth={active ? 2.3 : 1.9} aria-hidden />
            </span>
            <span className={active ? "font-bold text-white" : "font-medium"}>{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}
