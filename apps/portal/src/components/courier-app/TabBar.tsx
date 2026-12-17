"use client";

import { Banknote, ShoppingBag } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS = [
  { href: "/m", label: "Pedidos", icon: ShoppingBag },
  { href: "/m/finanzas", label: "Finanzas", icon: Banknote },
] as const;

/** Las dos pantallas de la app, abajo, al alcance del pulgar. Sin «Ruta»: el domiciliario no mira la ruta, sigue el paso que le toca. */
export function TabBar() {
  const pathname = usePathname();
  return (
    <nav className="flex shrink-0 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)]" aria-label="Secciones">
      {TABS.map(({ href, label, icon: Icon }) => {
        const active = href === "/m" ? pathname === "/m" : pathname.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={`ease-ui flex flex-1 flex-col items-center gap-0.5 py-2.5 text-[11px] font-semibold ${active ? "text-clapi" : "text-ink-3"}`}
          >
            <span className={`flex h-7 w-12 items-center justify-center rounded-full ${active ? "bg-clapi-soft" : ""}`}>
              <Icon size={20} strokeWidth={active ? 2.4 : 2} aria-hidden />
            </span>
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
