"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";

import { usePreferredNav } from "./prefs";

/** El logo de Waze: su figura blanca con contorno sobre el celeste de la marca. */
function WazeLogo() {
  return (
    <svg viewBox="-4 -4 32 32" width="22" height="22" aria-hidden className="shrink-0">
      <rect x="-4" y="-4" width="32" height="32" rx="8" fill="#33CCFF" />
      <path fill="#fff" d="M13.218 1.217c2.558 0 4.967.994 6.78 2.807a9.525 9.525 0 0 1 2.807 6.78A9.526 9.526 0 0 1 20 17.585a9.647 9.647 0 0 1-6.78 2.807h-2.46a3.008 3.008 0 0 0-2.93-2.41 3.03 3.03 0 0 0-2.534 1.367v.024a8.945 8.945 0 0 1-2.41-1.788c-.844-.844-1.316-1.614-1.515-2.11a2.858 2.858 0 0 0 1.441-.846 2.959 2.959 0 0 0 .795-2.036v-1.789c0-2.11.696-4.197 2.012-5.861 1.863-2.385 4.62-3.726 7.6-3.726z" />
      <path fill="#111" d="M13.218 0C9.915 0 6.835 1.49 4.723 4.148c-1.515 1.913-2.31 4.272-2.31 6.706v1.739c0 .894-.62 1.738-1.862 1.813-.298.025-.547.224-.547.522-.05.82.82 2.31 2.012 3.502.82.844 1.788 1.515 2.832 2.036a3 3 0 0 0 2.955 3.528 2.966 2.966 0 0 0 2.931-2.385h2.509c.323 1.689 2.086 2.856 3.974 2.21 1.64-.546 2.36-2.409 1.763-3.924a12.84 12.84 0 0 0 1.838-1.465 10.73 10.73 0 0 0 3.18-7.65c0-2.882-1.118-5.589-3.155-7.625A10.899 10.899 0 0 0 13.218 0zm0 1.217c2.558 0 4.967.994 6.78 2.807a9.525 9.525 0 0 1 2.807 6.78A9.526 9.526 0 0 1 20 17.585a9.647 9.647 0 0 1-6.78 2.807h-2.46a3.008 3.008 0 0 0-2.93-2.41 3.03 3.03 0 0 0-2.534 1.367v.024a8.945 8.945 0 0 1-2.41-1.788c-.844-.844-1.316-1.614-1.515-2.11a2.858 2.858 0 0 0 1.441-.846 2.959 2.959 0 0 0 .795-2.036v-1.789c0-2.11.696-4.197 2.012-5.861 1.863-2.385 4.62-3.726 7.6-3.726zm-2.41 5.986a1.192 1.192 0 0 0-1.191 1.192 1.192 1.192 0 0 0 1.192 1.193A1.192 1.192 0 0 0 12 8.395a1.192 1.192 0 0 0-1.192-1.192zm7.204 0a1.192 1.192 0 0 0-1.192 1.192 1.192 1.192 0 0 0 1.192 1.193 1.192 1.192 0 0 0 1.192-1.193 1.192 1.192 0 0 0-1.192-1.192zm-7.377 4.769a.596.596 0 0 0-.546.845 4.813 4.813 0 0 0 4.346 2.757 4.77 4.77 0 0 0 4.347-2.757.596.596 0 0 0-.547-.845h-.025a.561.561 0 0 0-.521.348 3.59 3.59 0 0 1-3.254 2.061 3.591 3.591 0 0 1-3.254-2.061.64.64 0 0 0-.546-.348z" />
    </svg>
  );
}

/** El pin de Google Maps, con sus cinco colores. */
function MapsLogo() {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden className="shrink-0">
      <path fill="#34A853" d="M19.527 4.799c1.212 2.608.937 5.678-.405 8.173-1.101 2.047-2.744 3.74-4.098 5.614-.619.858-1.244 1.75-1.669 2.727-.141.325-.263.658-.383.992-.121.333-.224.673-.34 1.008-.109.314-.236.684-.627.687h-.007c-.466-.001-.579-.53-.695-.887-.284-.874-.581-1.713-1.019-2.525-.51-.944-1.145-1.817-1.79-2.671L19.527 4.799z" />
      <path fill="#FBBC04" d="M8.545 7.705l-3.959 4.707c.724 1.54 1.821 2.863 2.871 4.18.247.31.494.622.737.936l4.984-5.925-.029.01c-1.741.601-3.691-.291-4.392-1.987a3.377 3.377 0 0 1-.209-.716c-.063-.437-.077-.761-.004-1.198l.001-.007z" />
      <path fill="#EA4335" d="M5.492 3.149l-.003.004c-1.947 2.466-2.281 5.88-1.117 8.77l4.785-5.689-.058-.05-3.607-3.035z" />
      <path fill="#4285F4" d="M14.661.436l-3.838 4.563a.295.295 0 0 1 .027-.01c1.6-.551 3.403.15 4.22 1.626.176.319.323.683.377 1.045.068.446.085.773.012 1.22l-.003.016 3.836-4.561A8.382 8.382 0 0 0 14.67.439l-.009-.003z" />
      <path fill="#1A73E8" d="M9.466 5.868L14.162.285l-.047-.012A8.31 8.31 0 0 0 11.986 0a8.439 8.439 0 0 0-6.169 2.766l-.016.018 3.665 3.084z" />
    </svg>
  );
}

/**
 * Un solo botón de navegación, al lado de la dirección, con la app preferida en Perfil (Waze o Google Maps).
 * Si la dirección no tiene coordenadas exactas, oculta la navegación y muestra
 * un botón discreto para copiar la dirección.
 */
export function NavButtons({
  waze,
  maps,
  hasCoords = true,
  address,
}: {
  waze: string;
  maps: string;
  hasCoords?: boolean;
  address?: string | null;
}) {
  const [preferred] = usePreferredNav();
  const [copied, setCopied] = useState(false);

  if (!hasCoords) {
    if (!address) return null;
    async function copyAddress() {
      try {
        await navigator.clipboard.writeText(address!);
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      } catch {
        window.prompt("Copia la dirección", address!);
      }
    }
    return (
      <button
        type="button"
        onClick={copyAddress}
        aria-label={copied ? "Dirección copiada" : "Copiar dirección"}
        className={`ease-ui flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-line bg-surface px-2.5 text-xs font-semibold active:scale-[0.98] ${
          copied ? "text-ok" : "text-ink"
        }`}
      >
        {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
        {copied ? "Copiada" : "Copiar"}
      </button>
    );
  }

  const isWaze = preferred === "waze";
  return (
    <a
      href={isWaze ? waze : maps}
      target="_blank"
      rel="noreferrer"
      aria-label={`Abrir en ${isWaze ? "Waze" : "Google Maps"}`}
      className="ease-ui flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-xl border border-line bg-surface pr-2.5 pl-1.5 text-xs font-semibold text-ink active:scale-[0.98]"
    >
      {isWaze ? <WazeLogo /> : <MapsLogo />}
      <span>{isWaze ? "Waze" : "Maps"}</span>
    </a>
  );
}
