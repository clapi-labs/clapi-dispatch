"use client";

import { Check, Copy, Phone } from "lucide-react";
import { useState } from "react";

function WhatsappIcon() {
  return (
    <svg viewBox="0 0 24 24" width={16} height={16} fill="currentColor" aria-hidden>
      <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z" />
    </svg>
  );
}

/** Copiar, llamar y abrir su chat de WhatsApp: botones pequeños junto al número. */
export function CopyPhone({ phone, call, whatsapp }: { phone: string; call: string | null; whatsapp: string | null }) {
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

  // Se ven de 32 px, pero responden al dedo un poco más arriba y abajo.
  const cls = "ease-ui relative flex h-8 min-w-8 shrink-0 items-center justify-center gap-1 rounded-lg text-xs font-bold after:absolute after:inset-x-0 after:-inset-y-1.5 after:content-[''] active:scale-95";
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <button type="button" onClick={copy} aria-label={copied ? "Copiado" : "Copiar número"} className={`${cls} border border-line bg-surface ${copied ? "text-ok" : "text-ink"}`}>
        {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
      </button>
      {call && (
        <a href={call} className={`${cls} bg-clapi px-2.5 text-white`}>
          <Phone size={13} aria-hidden />
          <span>Llamar</span>
        </a>
      )}
      {whatsapp && (
        <a href={whatsapp} target="_blank" rel="noopener noreferrer" aria-label="Abrir WhatsApp" className={`${cls} bg-[#25d366] text-white`}>
          <WhatsappIcon />
        </a>
      )}
    </div>
  );
}
