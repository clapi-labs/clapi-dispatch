"use client";

import { Check, Copy, Phone } from "lucide-react";
import { useState } from "react";

/** Copiar y llamar: dos botones a la mano, del mismo tamaño, junto al número. */
export function CopyPhone({ phone, call }: { phone: string; call: string | null }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    const digits = phone.replace(/[^\d+]/g, "");
    try {
      await navigator.clipboard.writeText(digits);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Sin permiso del portapapeles (navegador viejo, sin https): que lo copie a mano.
      window.prompt("Copia el número", digits);
    }
  }

  const cls = "ease-ui flex h-10 w-[4.25rem] shrink-0 flex-col items-center justify-center gap-0.5 rounded-lg text-[11px] font-semibold active:opacity-80";
  return (
    <>
      <button type="button" onClick={copy} className={`${cls} ${copied ? "bg-ok-soft text-ok" : "bg-sunken text-ink"}`}>
        {copied ? <Check size={18} aria-hidden /> : <Copy size={18} aria-hidden />}
        {copied ? "Copiado" : "Copiar"}
      </button>
      {call && (
        <a href={call} className={`${cls} bg-clapi text-white`}>
          <Phone size={18} aria-hidden />
          Llamar
        </a>
      )}
    </>
  );
}
