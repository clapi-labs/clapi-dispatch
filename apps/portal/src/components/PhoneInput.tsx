"use client";

import { PHONE_COUNTRIES, splitPhone, type PhoneCountryCode } from "@/lib/phone-countries";

/**
 * Teléfono con su país: Colombia por defecto, y los vecinos para los
 * domiciliarios de otros países. Pegar el número completo con "+" elige el
 * país solo. Quien lo usa guarda `code` y `local` y los junta con `joinPhone`.
 */
export function PhoneInput({
  code,
  local,
  onChange,
  autoFocus,
  className = "",
}: {
  code: PhoneCountryCode;
  local: string;
  onChange: (next: { code: PhoneCountryCode; local: string }) => void;
  autoFocus?: boolean;
  className?: string;
}) {
  const country = PHONE_COUNTRIES.find((c) => c.code === code) ?? PHONE_COUNTRIES[0];

  function type(value: string) {
    if (value.trim().startsWith("+") && value.replace(/\D/g, "").length > 10) {
      onChange(splitPhone(value));
      return;
    }
    onChange({ code, local: value });
  }

  return (
    <div className={`flex gap-2 ${className}`}>
      <select
        aria-label="País"
        value={code}
        onChange={(e) => onChange({ code: e.target.value as PhoneCountryCode, local })}
        className="ease-ui h-11 shrink-0 rounded-xl bg-sunken px-2 text-sm outline-none focus:ring-2 focus:ring-clapi/40"
      >
        {PHONE_COUNTRIES.map((c) => (
          <option key={c.code} value={c.code}>
            {c.flag} +{c.code}
          </option>
        ))}
      </select>
      <input
        autoFocus={autoFocus}
        value={local}
        onChange={(e) => type(e.target.value)}
        inputMode="tel"
        placeholder={`Celular (${country.example})`}
        className="ease-ui h-11 min-w-0 flex-1 rounded-xl bg-sunken px-3.5 text-sm outline-none focus:ring-2 focus:ring-clapi/40"
      />
    </div>
  );
}
