import type { AlertKind } from '../shared/alerts';
import type { HubApi } from '../shared/types';

// The alerts' sounds, made here (no audio file): soft sine chimes with a light echo.
// Each note is two sine oscillators and a faint one an octave above, through a gentle low-pass filter and a soft clipper.
// What waits for the user is a two-note chime (a fifth apart), the master's answer a single, quieter note.

interface Sound {
  /** [fundamental in Hz, start in s] of each impact. */
  hits: [number, number][];
  wave: OscillatorType;
  /** Spread between the two main oscillators, in cents. */
  detune: number;
  /** Level of the layer an octave above, relative to the main ones. */
  octave: number;
  /** Cutoff of the low-pass filter at the hit, then at the end of it, in Hz. */
  cutoff: [number, number];
  /** Soft clipper strength (1 = almost clean). */
  drive: number;
  /** Peak level of an impact (0 to 1) and how long it takes to fade out, in s. */
  gain: number;
  length: number;
  /** Delay of the echo in s; each repeat is quieter. */
  echo: number;
}

const WAITS: Sound = { hits: [[587, 0], [880, 0.2]], wave: 'sine', detune: 3, octave: 0.1, cutoff: [3000, 1500], drive: 1, gain: 0.18, length: 0.6, echo: 0.12 };
const SOUNDS: Record<AlertKind, Sound> = {
  permission: WAITS,
  question: WAITS,
  answer: { hits: [[659, 0]], wave: 'sine', detune: 3, octave: 0.1, cutoff: [3000, 1500], drive: 1, gain: 0.12, length: 0.6, echo: 0.12 },
};
const ATTACK_S = 0.015;
const ECHO_FEEDBACK = 0.1;
const ECHO_LEVEL = 0.08;
/** The echo has died out (10 % per repeat) within this after the last hit. */
const TAIL_S = 0.3;

/** tanh curve: it rounds the peaks instead of cutting them. */
function softClip(drive: number): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(1024);
  for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh((i / (curve.length - 1) * 2 - 1) * drive) / Math.tanh(drive);
  return curve;
}

let context: AudioContext | null = null;
let busyUntil = 0;

function play(kind: AlertKind): void {
  context ??= new AudioContext();
  // One sound at a time: a second alert during the first would only pile up on it.
  if (context.currentTime < busyUntil) return;
  const { hits, wave, detune, octave, cutoff, drive, gain, length, echo } = SOUNDS[kind];
  const now = context.currentTime;
  const out = context.createGain();
  const delay = context.createDelay(1);
  const feedback = context.createGain();
  const wet = context.createGain();
  const clip = context.createWaveShaper();
  clip.curve = softClip(drive);
  delay.delayTime.value = echo;
  feedback.gain.value = ECHO_FEEDBACK;
  wet.gain.value = ECHO_LEVEL;
  out.connect(context.destination);
  out.connect(delay);
  delay.connect(feedback).connect(delay);
  delay.connect(wet).connect(context.destination);
  let end = 0;
  for (const [freq, at] of hits) {
    const start = now + at;
    const filter = context.createBiquadFilter();
    const level = context.createGain();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(cutoff[0], start);
    filter.frequency.exponentialRampToValueAtTime(cutoff[1], start + length);
    level.gain.setValueAtTime(0, start);
    level.gain.linearRampToValueAtTime(gain, start + ATTACK_S);
    level.gain.exponentialRampToValueAtTime(0.0001, start + length);
    filter.connect(clip).connect(level).connect(out);
    for (const [hz, cents, mix] of [[freq, -detune, 0.5], [freq, detune, 0.5], [freq * 2, 0, octave]]) {
      const osc = context.createOscillator();
      const part = context.createGain();
      osc.type = wave;
      osc.frequency.value = hz;
      osc.detune.value = cents;
      part.gain.value = mix;
      osc.connect(part).connect(filter);
      osc.start(start);
      osc.stop(start + length);
    }
    end = Math.max(end, at + length);
  }
  busyUntil = now + end + TAIL_S;
  setTimeout(() => { out.disconnect(); delay.disconnect(); wet.disconnect(); }, (end + TAIL_S) * 1000);
}

export function initSounds(hub: HubApi): void {
  hub.onAlert(play);
}
