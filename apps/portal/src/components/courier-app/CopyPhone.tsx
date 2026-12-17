"use client";

import { Check, Copy, Phone } from "lucide-react";
import { useState } from "react";

/** Un teléfono que se copia con un toque (y se puede llamar con el botón de al lado). */
export function CopyPhone({ phone, call }: { phone: string; call: string | null }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    const digits = phone.replace(/[^\d+]/g, "");
    try {
      await navigator.clipboard.writeText(digits);
    } catch {
      // Sin permiso del portapapeles: se selecciona el número para que lo copie a mano.
      const range = document.createRange();
      const el = document.getElementById("copy-phone-text");
      if (el) {
        range.selectNodeContents(el);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
      }
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <span className="inline-flex items-center gap-2 align-middle">
      <button type="button" onClick={copy} className="inline-flex items-center gap-1.5 rounded-lg bg-sunken px-2.5 py-1 font-semibold text-ink active:bg-line">
        <span id="copy-phone-text">{phone}</span>
        {copied ? <Check size={14} className="text-ok" aria-hidden /> : <Copy size={14} className="text-ink-3" aria-hidden />}
        <span className="sr-only">{copied ? "Copiado" : "Copiar número"}</span>
      </button>
      {call && (
        <a href={call} aria-label="Llamar" className="flex h-8 w-8 items-center justify-center rounded-lg bg-sunken text-ink-2 active:bg-line">
          <Phone size={15} aria-hidden />
        </a>
      )}
      {copied && <span className="text-xs font-semibold text-ok">Copiado</span>}
    </span>
  );
}
