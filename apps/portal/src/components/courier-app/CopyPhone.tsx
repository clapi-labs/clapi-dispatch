"use client";

import { Check, Copy, Phone } from "lucide-react";
import { useState } from "react";

/** Copiar y llamar: botones compactos y táctiles junto al número. */
export function CopyPhone({ phone, call }: { phone: string; call: string | null }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    const digits = phone.replace(/[^\d+]/g, "");
    try {
      await navigator.clipboard.writeText(digits);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      window.prompt("Copia el número", digits);
    }
  }

  const cls = "ease-ui flex h-9 shrink-0 items-center justify-center gap-1 rounded-xl px-2.5 text-xs font-bold active:scale-95";
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <button type="button" onClick={copy} className={`${cls} ${copied ? "bg-ok-soft text-ok" : "bg-sunken text-ink"}`}>
        {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
        <span>{copied ? "Copiado" : "Copiar"}</span>
      </button>
      {call && (
        <a href={call} className={`${cls} bg-clapi text-white`}>
          <Phone size={14} aria-hidden />
          <span>Llamar</span>
        </a>
      )}
    </div>
  );
}
