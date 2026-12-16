"use client";

import { ChevronLeft, ChevronUp, FileText, Lock, Mic, Pause, Paperclip, Play, SendHorizontal, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Modal } from "@/components/Modal";
import { ATTACHMENT_ACCEPT, attachmentKind, fileSize, MAX_ATTACHMENT_BYTES } from "@/lib/attachments";
import { downloadUrl, mediaUrl } from "@/lib/media";
import type { ChatMedia } from "@/lib/types";

/** «0:07», «1:23». */
function clockOf(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// Lo que llega o se mandó: la nota de voz y el documento
// ---------------------------------------------------------------------------

const BARS = 32;

/** Las barras de la onda: no se mide el audio, se dibujan como en WhatsApp a
 *  partir del id del mensaje (siempre las mismas para el mismo audio). */
function waveform(seed: number): number[] {
  let x = seed * 9301 + 49297;
  return Array.from({ length: BARS }, (_, i) => {
    x = (x * 9301 + 49297) % 233280;
    const r = x / 233280;
    const swell = Math.sin((i / BARS) * Math.PI);
    return 0.25 + 0.75 * Math.min(1, 0.35 * swell + 0.65 * r);
  });
}

const SPEEDS = [1, 1.5, 2] as const;

/** La nota de voz como en WhatsApp: el botón, la onda que se va llenando (se
 *  toca para adelantar), el tiempo y la velocidad. */
export function VoiceNote({ messageId, mine }: { messageId: number; mine: boolean }) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState<number | null>(null);
  const [current, setCurrent] = useState(0);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);
  const [failed, setFailed] = useState(false);
  const bars = useMemo(() => waveform(messageId), [messageId]);
  const progress = duration ? current / duration : 0;

  function toggle() {
    const el = audio.current;
    if (!el) return;
    if (el.paused) {
      // Solo suena una a la vez, como en WhatsApp.
      document.querySelectorAll<HTMLAudioElement>("audio[data-voice-note]").forEach((other) => other !== el && other.pause());
      void el.play().catch(() => setFailed(true));
    } else el.pause();
  }

  function seek(e: React.MouseEvent<HTMLDivElement>) {
    const el = audio.current;
    if (!el || !duration) return;
    const box = e.currentTarget.getBoundingClientRect();
    el.currentTime = Math.min(duration, Math.max(0, ((e.clientX - box.left) / box.width) * duration));
    setCurrent(el.currentTime);
  }

  function nextSpeed() {
    const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length];
    setSpeed(next);
    if (audio.current) audio.current.playbackRate = next;
  }

  if (failed) return <p className="mb-1 text-xs text-ink-3">No se pudo reproducir el audio.</p>;

  return (
    <div className="mb-1 flex w-64 max-w-full items-center gap-2.5 py-0.5">
      <audio
        ref={audio}
        data-voice-note
        src={mediaUrl(messageId)}
        preload="metadata"
        onLoadedMetadata={(e) => Number.isFinite(e.currentTarget.duration) && setDuration(e.currentTarget.duration)}
        onDurationChange={(e) => Number.isFinite(e.currentTarget.duration) && setDuration(e.currentTarget.duration)}
        onTimeUpdate={(e) => setCurrent(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={(e) => {
          setPlaying(false);
          e.currentTarget.currentTime = 0;
          setCurrent(0);
        }}
        onError={() => setFailed(true)}
      />
      <button
        type="button"
        onClick={toggle}
        aria-label={playing ? "Pausar audio" : "Reproducir audio"}
        className={`ease-ui flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white shadow-sm ${mine ? "bg-[#4d8c6f]" : "bg-clapi"}`}
      >
        {playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" className="ml-0.5" />}
      </button>
      <div className="min-w-0 flex-1">
        <div role="slider" aria-label="Avance del audio" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)} tabIndex={-1} onClick={seek} className="flex h-7 cursor-pointer items-center gap-[2px]">
          {bars.map((h, i) => (
            <span
              key={i}
              style={{ height: `${Math.round(h * 100)}%` }}
              className={`w-[3px] shrink-0 rounded-full transition-colors ${i / BARS < progress ? (mine ? "bg-[#4d8c6f]" : "bg-clapi") : "bg-ink-3/35"}`}
            />
          ))}
        </div>
        <div className="mt-0.5 flex items-center justify-between text-[11px] tabular-nums text-ink-3">
          <span>{clockOf(playing || current > 0 ? current : (duration ?? 0))}</span>
          <button type="button" onClick={nextSpeed} className="rounded-full bg-ink/10 px-1.5 font-semibold text-ink-2 hover:bg-ink/15" aria-label="Velocidad">
            {speed}×
          </button>
        </div>
      </div>
    </div>
  );
}

/** El documento: su ícono, el nombre, el peso y el botón para bajarlo. */
export function DocumentCard({ messageId, media }: { messageId: number; media: Extract<ChatMedia, { status: "stored" }> }) {
  const name = media.name ?? "Documento";
  const ext = name.toLowerCase().match(/\.([a-z0-9]{1,5})$/)?.[1]?.toUpperCase() ?? "DOC";
  return (
    <a
      href={downloadUrl(messageId)}
      download={name}
      className="ease-ui mb-1 flex w-64 max-w-full items-center gap-3 rounded-xl bg-ink/5 px-3 py-2.5 hover:bg-ink/10"
      title={`Descargar ${name}`}
    >
      <span className="flex h-10 w-9 shrink-0 flex-col items-center justify-center rounded-md bg-surface text-clapi shadow-sm">
        <FileText size={16} />
        <span className="text-[8px] font-bold leading-none">{ext}</span>
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-ink">{name}</span>
        <span className="block text-[11px] text-ink-3">
          {fileSize(media.bytes)} · {ext}
        </span>
      </span>
    </a>
  );
}

// ---------------------------------------------------------------------------
// Lo que manda la central: adjuntar y grabar
// ---------------------------------------------------------------------------

export type Upload = (file: Blob, opts: { kind?: "audio"; caption?: string; name: string }) => Promise<string | null>;

/** El clip: elige una foto o un documento, lo muestra antes de mandarlo y
 *  deja escribir un pie, como en WhatsApp. */
export function AttachButton({ upload, disabled }: { upload: Upload; disabled?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [caption, setCaption] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preview = useMemo(() => (file && attachmentKind(file.type, file.name) === "image" ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);

  function pick(chosen: File | undefined) {
    if (!chosen) return;
    const kind = attachmentKind(chosen.type, chosen.name);
    setError(
      !kind
        ? "WhatsApp solo acepta fotos (JPG, PNG) y documentos PDF, Word, Excel, PowerPoint o texto."
        : chosen.size > MAX_ATTACHMENT_BYTES[kind]
          ? `Pesa ${fileSize(chosen.size)}: el máximo es ${fileSize(MAX_ATTACHMENT_BYTES[kind])}.`
          : null,
    );
    setCaption("");
    setFile(chosen);
  }

  async function send() {
    if (!file || error) return;
    setBusy(true);
    const failed = await upload(file, { caption, name: file.name });
    setBusy(false);
    if (failed) setError(failed);
    else setFile(null);
  }

  return (
    <>
      <input
        ref={input}
        type="file"
        accept={ATTACHMENT_ACCEPT}
        className="hidden"
        onChange={(e) => {
          pick(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <button
        type="button"
        disabled={disabled}
        onClick={() => input.current?.click()}
        aria-label="Adjuntar foto o documento"
        title="Adjuntar foto o documento"
        className="ease-ui flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-ink-2 hover:bg-sunken disabled:opacity-40"
      >
        <Paperclip size={18} />
      </button>

      {file && (
        <Modal label="Enviar archivo" onClose={() => !busy && setFile(null)}>
          <p className="text-base font-semibold text-ink">Enviar {preview ? "foto" : "documento"}</p>
          {preview ? (
            // eslint-disable-next-line @next/next/no-img-element -- vista previa local, sin pasar por el servidor
            <img src={preview} alt="Vista previa" className="max-h-72 w-full rounded-xl bg-sunken object-contain" />
          ) : (
            <div className="flex items-center gap-3 rounded-xl bg-sunken px-3 py-3">
              <FileText size={22} className="shrink-0 text-clapi" />
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold">{file.name}</span>
                <span className="block text-xs text-ink-3">{fileSize(file.size)}</span>
              </span>
            </div>
          )}
          {error ? (
            <p className="rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger">{error}</p>
          ) : (
            <input
              autoFocus
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void send()}
              maxLength={1000}
              placeholder="Escribe un mensaje (opcional)"
              className="ease-ui h-11 rounded-xl bg-sunken px-3.5 text-sm outline-none focus:ring-2 focus:ring-clapi/40"
            />
          )}
          <div className="flex gap-2">
            <button type="button" disabled={busy} onClick={() => setFile(null)} className="ease-ui h-10 flex-1 rounded-xl bg-sunken text-sm font-semibold text-ink-2">
              Cancelar
            </button>
            <button
              type="button"
              disabled={busy || !!error}
              onClick={() => void send()}
              className="ease-ui flex h-10 flex-1 items-center justify-center gap-2 rounded-xl bg-clapi text-sm font-semibold text-white disabled:opacity-50"
            >
              <SendHorizontal size={15} /> {busy ? "Enviando…" : "Enviar"}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

/** El formato en que graba el navegador: OGG en Firefox, WebM en Chrome, MP4 en
 *  Safari. Cualquiera sirve: el bot lo pasa a un audio que WhatsApp acepta. */
function recorderType(): string {
  for (const type of ["audio/ogg;codecs=opus", "audio/webm;codecs=opus", "audio/mp4", "audio/webm"]) {
    if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(type)) return type;
  }
  return "";
}

const MAX_RECORDING_S = 15 * 60;
/** Cuánto hay que deslizar (px): hacia arriba para dejarla grabando sola, a la
 *  izquierda para descartarla. */
const LOCK_PX = 70;
const CANCEL_PX = 110;
/** Un toque corto (menos de esto, en ms) no es mantener: deja la grabación
 *  bloqueada, como un clic en WhatsApp Web. */
const TAP_MS = 350;

type Recording = { recorder: MediaRecorder; stream: MediaStream; chunks: Blob[]; started: number; context: AudioContext; analyser: AnalyserNode };
/** `holding`: el dedo sigue en el micrófono; `locked`: graba sola, con papelera y enviar. */
type Phase = "idle" | "holding" | "locked";

/**
 * Grabar una nota de voz, como en WhatsApp: el micrófono reemplaza el botón de
 * enviar cuando la caja está vacía. Se mantiene presionado para grabar y al
 * soltar se manda; deslizando hacia arriba queda grabando sola (con papelera y
 * enviar) y deslizando a la izquierda se descarta. Un toque o un clic también
 * la deja grabando sola.
 */
export function VoiceRecorder({ upload, onState }: { upload: Upload; onState: (recording: boolean) => void }) {
  const rec = useRef<Recording | null>(null);
  const phaseRef = useRef<Phase>("idle");
  const [phase, setPhaseState] = useState<Phase>("idle");
  const press = useRef<{ x: number; y: number; at: number; from: Phase } | null>(null);
  /** Se soltó o descartó antes de que el micrófono arrancara. */
  const abandoned = useRef(false);
  const [drag, setDrag] = useState({ x: 0, y: 0 });
  const [seconds, setSeconds] = useState(0);
  const [levels, setLevels] = useState<number[]>(() => Array(28).fill(0.08));
  const [live, setLive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function setPhase(next: Phase) {
    if (phaseRef.current === next) return;
    phaseRef.current = next;
    setPhaseState(next);
    onState(next !== "idle");
  }

  // El tiempo y la onda en vivo mientras graba.
  useEffect(() => {
    if (!live) return;
    let frame = 0;
    const data = new Uint8Array(256);
    const tick = () => {
      const r = rec.current;
      if (!r) return;
      const elapsed = (Date.now() - r.started) / 1000;
      setSeconds(elapsed);
      if (elapsed >= MAX_RECORDING_S) {
        void finish(true);
        return;
      }
      r.analyser.getByteTimeDomainData(data);
      let peak = 0;
      for (const v of data) peak = Math.max(peak, Math.abs(v - 128) / 128);
      setLevels((prev) => [...prev.slice(1), Math.max(0.08, Math.min(1, peak * 2.2))]);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
    // `finish` cambia en cada pintada; el bucle solo depende de si está grabando.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live]);

  // Si se cierra el chat grabando, se suelta el micrófono.
  useEffect(() => () => stopAll(), []);

  function stopAll() {
    abandoned.current = true;
    const r = rec.current;
    if (!r) return;
    if (r.recorder.state !== "inactive") r.recorder.stop();
    r.stream.getTracks().forEach((t) => t.stop());
    void r.context.close().catch(() => {});
  }

  async function start() {
    setError(null);
    abandoned.current = false;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setPhase("idle");
      setError("Este navegador no deja grabar audio.");
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      setPhase("idle");
      setError("Permite el micrófono en el navegador para grabar.");
      return;
    }
    // Se soltó o se descartó mientras el navegador pedía el micrófono.
    if (abandoned.current || phaseRef.current === "idle") {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    const type = recorderType();
    const recorder = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 48_000 } : undefined);
    const context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    context.createMediaStreamSource(stream).connect(analyser);
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.start(250);
    rec.current = { recorder, stream, chunks, started: Date.now(), context, analyser };
    navigator.vibrate?.(15);
    setSeconds(0);
    setLevels(Array(28).fill(0.08));
    setLive(true);
  }

  async function finish(send: boolean) {
    setDrag({ x: 0, y: 0 });
    setPhase("idle");
    const r = rec.current;
    if (!r) {
      abandoned.current = true;
      return;
    }
    rec.current = null;
    setLive(false);
    const stopped = new Promise<void>((resolve) => {
      r.recorder.onstop = () => resolve();
    });
    if (r.recorder.state !== "inactive") r.recorder.stop();
    await stopped;
    r.stream.getTracks().forEach((t) => t.stop());
    void r.context.close().catch(() => {});
    const elapsed = (Date.now() - r.started) / 1000;
    // Un toque sin querer (menos de un segundo) no se manda.
    if (!send || elapsed < 1) return;
    const blob = new Blob(r.chunks, { type: r.recorder.mimeType || "audio/webm" });
    setBusy(true);
    const failed = await upload(blob, { kind: "audio", name: "nota-de-voz" });
    setBusy(false);
    if (failed) setError(failed);
  }

  function onPointerDown(e: React.PointerEvent<HTMLButtonElement>) {
    if (busy || e.button !== 0) return;
    press.current = { x: e.clientX, y: e.clientY, at: Date.now(), from: phaseRef.current };
    if (phaseRef.current !== "idle") return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ x: 0, y: 0 });
    setPhase("holding");
    void start();
  }

  function onPointerMove(e: React.PointerEvent<HTMLButtonElement>) {
    const p = press.current;
    if (!p || phaseRef.current !== "holding") return;
    const x = Math.min(0, e.clientX - p.x);
    const y = Math.min(0, e.clientY - p.y);
    if (-y >= LOCK_PX) {
      navigator.vibrate?.(15);
      setDrag({ x: 0, y: 0 });
      setPhase("locked");
    } else if (-x >= CANCEL_PX) {
      press.current = null;
      void finish(false);
    } else {
      // Se mueve en un solo sentido a la vez, el que más se deslizó.
      setDrag(-x > -y ? { x, y: 0 } : { x: 0, y });
    }
  }

  function onPointerUp() {
    const p = press.current;
    press.current = null;
    if (!p) return;
    if (p.from === "locked") {
      if (phaseRef.current === "locked") void finish(true);
      return;
    }
    if (phaseRef.current !== "holding") return;
    if (Date.now() - p.at < TAP_MS) {
      setDrag({ x: 0, y: 0 });
      setPhase("locked");
    } else void finish(true);
  }

  // Con el teclado (Enter o espacio): empieza bloqueada y el segundo la manda.
  function onKeyboardClick(e: React.MouseEvent<HTMLButtonElement>) {
    if (e.detail !== 0 || busy) return;
    if (phaseRef.current === "idle") {
      setPhase("locked");
      void start();
    } else if (phaseRef.current === "locked") void finish(true);
  }

  const cancelProgress = Math.min(1, -drag.x / CANCEL_PX);
  const lockProgress = Math.min(1, -drag.y / LOCK_PX);

  // El botón no cambia de lugar en el árbol: si se volviera a montar, el
  // navegador soltaría el dedo a mitad del gesto.
  return (
    <div className={phase === "idle" ? "contents" : "flex min-w-0 flex-1 items-center gap-2"}>
      {phase === "idle" && error && (
        <p className="absolute bottom-full left-3 right-3 mb-2 rounded-lg bg-danger-soft px-3 py-2 text-xs text-danger lg:left-5 lg:right-5">{error}</p>
      )}
      {phase === "locked" && (
        <button
          type="button"
          onClick={() => void finish(false)}
          aria-label="Descartar nota de voz"
          title="Descartar"
          className="ease-ui flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-ink-3 hover:bg-danger-soft hover:text-danger"
        >
          <Trash2 size={18} />
        </button>
      )}
      {phase !== "idle" && (
        <div className="flex h-10 min-w-0 flex-1 items-center gap-2.5 overflow-hidden rounded-xl bg-sunken px-3">
          <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${cancelProgress > 0.6 ? "bg-ink-3" : "animate-pulse bg-danger"}`} />
          <span className="w-10 shrink-0 text-sm font-semibold tabular-nums text-ink">{clockOf(seconds)}</span>
          {phase === "holding" ? (
            <span
              style={{ transform: `translateX(${drag.x}px)`, opacity: 1 - cancelProgress * 0.8 }}
              className="flex min-w-0 flex-1 select-none items-center justify-center gap-1 whitespace-nowrap text-xs font-medium text-ink-3"
            >
              <ChevronLeft size={14} className="shrink-0" /> Desliza para cancelar
            </span>
          ) : (
            <span className="flex h-6 min-w-0 flex-1 items-center justify-end gap-[2px] overflow-hidden">
              {levels.map((l, i) => (
                <span key={i} style={{ height: `${Math.round(l * 100)}%` }} className="w-[3px] shrink-0 rounded-full bg-clapi/70" />
              ))}
            </span>
          )}
        </div>
      )}
      <span className="relative shrink-0">
        {phase === "holding" && (
          <span
            style={{ transform: `translate(-50%, ${drag.y * 0.6}px)`, opacity: 0.7 + lockProgress * 0.3 }}
            className="pointer-events-none absolute bottom-full left-1/2 mb-3 flex flex-col items-center gap-1 rounded-full bg-surface px-2 pb-1.5 pt-2 text-ink-2 shadow-lg ring-1 ring-line"
          >
            <Lock size={15} className={lockProgress > 0.6 ? "text-clapi" : undefined} />
            <ChevronUp size={14} className="animate-bounce" />
          </span>
        )}
        <button
          type="button"
          disabled={busy}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => {
            press.current = null;
            if (phaseRef.current === "holding") void finish(false);
          }}
          onClick={onKeyboardClick}
          onContextMenu={(e) => e.preventDefault()}
          aria-label={phase === "locked" ? "Enviar nota de voz" : "Mantén presionado para grabar una nota de voz"}
          title={phase === "locked" ? "Enviar" : "Mantén presionado para grabar · desliza arriba para bloquear"}
          style={phase === "holding" ? { transform: `translate(${drag.x * 0.3}px, ${drag.y * 0.3}px) scale(1.25)` } : undefined}
          className="ease-ui flex h-10 w-10 touch-none select-none items-center justify-center rounded-xl bg-clapi text-white disabled:opacity-60 [-webkit-touch-callout:none]"
        >
          {busy ? (
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" />
          ) : phase === "locked" ? (
            <SendHorizontal size={16} />
          ) : (
            <Mic size={17} />
          )}
        </button>
      </span>
    </div>
  );
}
