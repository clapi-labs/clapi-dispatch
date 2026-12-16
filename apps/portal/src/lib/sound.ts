/**
 * Los sonidos del portal, sintetizados con Web Audio: sin archivo de audio que
 * cargar ni que pueda fallar. Son dos y no se parecen, para distinguirlos sin mirar:
 *  - `playChime`: un chat pide ayuda. Dos notas suaves que suben (La5 → Mi6).
 *  - `playAlarm`: un viaje entró en bloqueo crítico. Tres notas de campana que
 *    bajan (Mi5 → Do5 → Sol4), graves y suaves, dichas dos veces.
 *
 * Los navegadores no dejan sonar nada hasta que la persona toca la página una
 * vez; `unlockAudio()` se engancha al primer toque (ver TripsProvider).
 */
let ctx: AudioContext | null = null;

export function unlockAudio() {
  try {
    if (!ctx) ctx = new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
  } catch {
    // Sin Web Audio: la alerta visual sigue funcionando.
  }
}

export function isAudioReady() {
  return ctx !== null && ctx.state === "running";
}

export function playChime() {
  if (!ctx || ctx.state !== "running") return;
  const audio = ctx;
  const start = audio.currentTime;

  [880, 1318.5].forEach((freq, i) => {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    const t = start + i * 0.13;
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.16, t + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
    osc.connect(gain);
    gain.connect(audio.destination);
    osc.start(t);
    osc.stop(t + 0.5);
  });
}

/**
 * Aviso de bloqueo crítico: tres notas de campana que bajan (Mi5 → Do5 → Sol4), grave y suave, dichas
 * dos veces. Se distingue del timbre de los chats, que son dos notas agudas que suben, sin ser un susto.
 */
export function playAlarm() {
  if (!ctx || ctx.state !== "running") return;
  const audio = ctx;
  const start = audio.currentTime;

  [0, 1.1].forEach((round, r) => {
    [659.3, 523.3, 392].forEach((freq, i) => {
      const t = start + round + i * 0.24;
      // Un armónico flojito le da cuerpo de campana a la nota.
      [
        { mult: 1, peak: r === 0 ? 0.15 : 0.1 },
        { mult: 2, peak: r === 0 ? 0.04 : 0.025 },
      ].forEach(({ mult, peak }) => {
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        osc.type = "sine";
        osc.frequency.value = freq * mult;
        gain.gain.setValueAtTime(0, t);
        gain.gain.linearRampToValueAtTime(peak, t + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.7);
        osc.connect(gain);
        gain.connect(audio.destination);
        osc.start(t);
        osc.stop(t + 0.75);
      });
    });
  });
}
