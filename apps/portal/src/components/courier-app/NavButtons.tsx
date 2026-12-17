/** Waze y Google Maps con su marca, para abrir la ruta con un toque. */
function WazeLogo() {
  return (
    <svg viewBox="0 0 32 32" width="22" height="22" aria-hidden>
      <path fill="#33CCFF" d="M16 3C9.4 3 4.5 7.9 4.5 14c0 1.7.4 3.3 1.1 4.7-.6 1.6-1.6 2.7-2.6 3.3 2.1.4 4 0 5.6-.9 1.6.8 3.5 1.2 5.5 1.2 6.6 0 11.5-4.9 11.5-11.5S22.6 3 16 3z" transform="translate(1 1)" />
      <circle cx="13" cy="14" r="1.5" fill="#1f2d3d" />
      <circle cx="20.5" cy="14" r="1.5" fill="#1f2d3d" />
      <path d="M13 18.2c1.2 1.3 4.3 1.3 5.5 0" stroke="#1f2d3d" strokeWidth="1.5" strokeLinecap="round" fill="none" />
      <circle cx="12" cy="25.5" r="2" fill="#1f2d3d" />
      <circle cx="21" cy="25.5" r="2" fill="#1f2d3d" />
    </svg>
  );
}

function MapsLogo() {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden>
      <path fill="#EA4335" d="M12 2C8.1 2 5 5.1 5 9c0 5.2 7 13 7 13s7-7.8 7-13c0-3.9-3.1-7-7-7z" />
      <path fill="#FBBC04" d="M12 2c-1.9 0-3.6.8-4.9 2L12 9.2z" />
      <path fill="#4285F4" d="M7.1 4A7 7 0 0 0 5 9c0 1.2.3 2.5.8 3.8L12 9.2z" />
      <path fill="#34A853" d="M12 22s4.1-4.6 6-8.6L12 9.2z" />
      <circle cx="12" cy="9" r="2.6" fill="#fff" />
    </svg>
  );
}

export function NavButtons({ waze, maps }: { waze: string; maps: string }) {
  const cls = "ease-ui flex h-12 flex-1 items-center justify-center gap-2 rounded-xl border border-line bg-surface text-[15px] font-semibold text-ink active:bg-sunken";
  return (
    <div className="flex gap-2.5">
      <a href={waze} target="_blank" rel="noreferrer" className={cls}>
        <WazeLogo /> Waze
      </a>
      <a href={maps} target="_blank" rel="noreferrer" className={cls}>
        <MapsLogo /> Google Maps
      </a>
    </div>
  );
}
