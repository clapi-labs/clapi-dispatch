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

/**
 * El aviso de un pedido nuevo para el domiciliario, con la app a la vista: una
 * campanita que sube (Mi5 → Sol♯5 → Si5 → Mi6), dicha dos veces (≈ 2,4 s), y una
 * vibración. Suena redonda y clara, sin ser un susto; solo avisa, el pedido ya
 * está en su ruta. Con la app cerrada o el celular bloqueado avisa la
 * notificación (sw.js).
 */
function bell(start: number, audio: AudioContext) {
  const notes = [659.3, 830.6, 987.8, 1318.5];
  notes.forEach((freq, i) => {
    const last = i === notes.length - 1;
    const t = start + i * 0.15;
    // Un par de armónicos flojitos le dan cuerpo de campana a la nota.
    [
      { mult: 1, peak: 0.17 },
      { mult: 2, peak: 0.05 },
      { mult: 3, peak: 0.015 },
    ].forEach(({ mult, peak }) => {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = "sine";
      osc.frequency.value = freq * mult;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(peak, t + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + (last ? 1.1 : 0.55));
      osc.connect(gain);
      gain.connect(audio.destination);
      osc.start(t);
      osc.stop(t + (last ? 1.15 : 0.6));
    });
  });
}

export function playNewOrder() {
  navigator.vibrate?.([350, 120, 350, 120, 350]);
  if (!ctx || ctx.state !== "running") return;
  bell(ctx.currentTime, ctx);
  bell(ctx.currentTime + 1.3, ctx);
}

/**
 * La sensación de un paso hecho en la app. Entregar es lo grande: una vibración
 * que se siente y cuatro notas que suben. Recoger y lo demás, apenas un toque.
 * `soft` y `big` respetan el silencio del celular: la vibración y el sonido
 * simplemente no salen si el navegador no los deja.
 */
export function playStepDone(kind: "soft" | "big") {
  if (kind === "big") navigator.vibrate?.([40, 50, 40, 50, 220]);
  else navigator.vibrate?.(25);
  if (!ctx || ctx.state !== "running") return;
  const audio = ctx;
  const start = audio.currentTime;
  const notes = kind === "big" ? [523.3, 659.3, 784, 1046.5] : [880];
  notes.forEach((freq, i) => {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    const t = start + i * 0.11;
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(kind === "big" ? 0.22 : 0.1, t + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + (kind === "big" && i === notes.length - 1 ? 0.7 : 0.3));
    osc.connect(gain);
    gain.connect(audio.destination);
    osc.start(t);
    osc.stop(t + 0.75);
  });
}
