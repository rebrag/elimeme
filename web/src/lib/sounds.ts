/**
 * Alert sounds drawn with the Web Audio API, so nothing ships as a file, and spoken alerts through the browser's
 * own voices. A browser plays nothing until the page has had a click; `unlock` is called from the bell button.
 */
import type { SoundId } from "./feed-prefs.js";

export const SOUND_LABELS: Record<SoundId, string> = {
  beep: "Beep",
  ding: "Ding",
  chime: "Chime",
  coin: "Coin",
  buzz: "Buzz",
  alarm: "Alarm",
};

let context: AudioContext | null = null;

function audio(): AudioContext | null {
  if (typeof AudioContext === "undefined") return null;
  context ??= new AudioContext();
  return context;
}

/** Resumes the audio context from a user gesture; true when sound can play. */
export async function unlock(): Promise<boolean> {
  const ctx = audio();
  if (!ctx) return false;
  if (ctx.state === "suspended") {
    try {
      await ctx.resume();
    } catch {
      return false;
    }
  }
  return ctx.state === "running";
}

interface Note {
  /** Hz. */
  freq: number;
  /** Seconds after the start. */
  at: number;
  /** Seconds. */
  length: number;
  type: OscillatorType;
  /** Peak gain, 0 to 1, before the volume. */
  gain: number;
  /** A second frequency to glide to over the note. */
  glide?: number;
}

const SCORES: Record<SoundId, Note[]> = {
  beep: [{ freq: 880, at: 0, length: 0.14, type: "square", gain: 0.25 }],
  ding: [{ freq: 1318, at: 0, length: 0.5, type: "sine", gain: 0.5 }],
  chime: [
    { freq: 1046, at: 0, length: 0.45, type: "sine", gain: 0.4 },
    { freq: 1568, at: 0.12, length: 0.55, type: "sine", gain: 0.35 },
  ],
  coin: [
    { freq: 988, at: 0, length: 0.09, type: "square", gain: 0.25 },
    { freq: 1319, at: 0.09, length: 0.3, type: "square", gain: 0.25 },
  ],
  buzz: [{ freq: 160, at: 0, length: 0.28, type: "sawtooth", gain: 0.3, glide: 120 }],
  alarm: [
    { freq: 700, at: 0, length: 0.12, type: "square", gain: 0.25 },
    { freq: 950, at: 0.14, length: 0.12, type: "square", gain: 0.25 },
    { freq: 700, at: 0.28, length: 0.12, type: "square", gain: 0.25 },
    { freq: 950, at: 0.42, length: 0.12, type: "square", gain: 0.25 },
  ],
};

/** Plays a built-in sound at the volume (0 to 1); silent when the page has had no click yet. */
export function play(id: SoundId, volume: number): boolean {
  const ctx = audio();
  if (!ctx || ctx.state !== "running") return false;
  const start = ctx.currentTime + 0.01;
  for (const note of SCORES[id]) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = note.type;
    osc.frequency.setValueAtTime(note.freq, start + note.at);
    if (note.glide) osc.frequency.linearRampToValueAtTime(note.glide, start + note.at + note.length);
    const peak = Math.max(0, Math.min(1, volume)) * note.gain;
    gain.gain.setValueAtTime(0.0001, start + note.at);
    gain.gain.exponentialRampToValueAtTime(Math.max(peak, 0.0001), start + note.at + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + note.at + note.length);
    osc.connect(gain).connect(ctx.destination);
    osc.start(start + note.at);
    osc.stop(start + note.at + note.length + 0.02);
  }
  return true;
}

/** Says the text, dropping anything still queued so a burst of posts does not pile up. */
export function speak(text: string, volume: number): boolean {
  if (typeof speechSynthesis === "undefined" || typeof SpeechSynthesisUtterance === "undefined") return false;
  speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.volume = Math.max(0, Math.min(1, volume));
  utterance.rate = 1.1;
  speechSynthesis.speak(utterance);
  return true;
}
