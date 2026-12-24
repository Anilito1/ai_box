import {
  AnimationMixer,
  BackSide,
  BoxGeometry,
  CustomBlending,
  DirectionalLight,
  LoopOnce,
  LoopRepeat,
  Mesh,
  MeshBasicMaterial,
  OrthographicCamera,
  PMREMGenerator,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  SkinnedMesh,
  SrcAlphaFactor,
  WebGLRenderer,
  ZeroFactor,
  type AnimationAction,
  type AnimationClip,
  type Material,
  type MeshStandardMaterial,
  type Object3D,
  type Skeleton,
  type Texture,
  type WebGLRenderTarget,
} from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import glb from '../../../assets/clawd.glb';
import { atBeat, CALM_BEATS, nextBeat, SLACK_MS, untilBeat } from '../beat';
import type { MascotId } from '../mascot';
import { columnsOf, frameAt, leaving, momentOf, reelOf, type Reel } from './reel';
import { CLIPS, frameRate, MAX_STEP_S, REST, SLOWEST_FPS, type Clip, type Hat, type Mind, type Pose } from './state';

declare global {
  interface Window {
    /** The models besides Clawd, each set by its own file (build.mjs) once loaded. */
    hubMascots?: Partial<Record<MascotId, Uint8Array>>;
  }
}

// One WebGL context for every mascot (Chromium caps a page near 16): each view is rendered in turn into the shared
// offscreen canvas, then handed to its own canvas as an ImageBitmap, a GPU copy (drawImage into a small 2D canvas
// would read the pixels back to the CPU). Scrolling, clipping and hiding stay with the DOM.
//
// Every frame put on a canvas costs the same whatever draws it, so all the mascots' go on screen together, on the beat
// the rest of the window moves on (beat.ts), and frames are only drawn while something moves:
// - at work, the pace of frameRate (state.ts): 12 fps, 24 for a reaction of the large mascot of the open conversation,
//   half as fast on battery;
// - at rest, a still pose, livened now and then by a blink or a fidget while someone is at the hub (presence.ts);
// - a closed session, or any with the hub out of focus, is drawn once per change; a hidden hub draws nothing.
// A loop at work, which goes on for minutes, is drawn once as a reel (reel.ts) then slid: only what is worth a frame of
// its own (a reaction, a blink, going from one loop to another) is drawn live.

/** Frames are drawn this long before the beat they show on: the GPU hands a bitmap back a few milliseconds later. */
const LEAD_MS = 20;
const BASE_FADE_S = 0.25;
const SHOT_FADE_S = 0.1;
const OVERLAY_FADE_S = 0.3;
/** A resting view still checks its mind this often (drowsiness, a fidget due), without drawing. */
const REST_CHECK_MS = 1000;
/** A loop has played this long before it is worth a reel, and this many frames of reels are drawn on a beat, in all. */
const REEL_AFTER_MS = 500;
const REEL_FRAMES_A_BEAT = 4;
const HAT_BONES: Record<Hat, string> = {
  crown: 'prop_crown',
  pumpkin: 'prop_hat_pumpkin',
  santa: 'prop_hat_santa',
  party: 'prop_party_hat',
  nightcap: 'prop_nightcap',
};
/** Frame of a loop shown on a still Clawd: a moment that reads well (a Z in the air, stars around the head). */
const STILL_AT: Partial<Record<Clip, number>> = { sleep_loop: 1.4, ko_loop: 0.3 };
/** The sweat drop on a still Clawd, halfway down its temple. */
const SWEAT_STILL_AT = 0.6;
/** The material a worker's own shade goes on; none for a mascot whose colours are its provider's (a gradient). */
const RECOLOR: Record<MascotId, string | null> = { clawd: 'mat_body', codex: 'mat_body', gemini: null, deepseek: null };
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

/** One mascot's model, shared by all its views. */
export interface Model {
  readonly rig: Object3D;
  readonly camera: PerspectiveCamera;
  readonly clips: Map<string, AnimationClip>;
  /** Clips that set the face the blink closes to another value (an expression): a blink over them would show both. */
  readonly expressions: Set<string>;
  readonly recolor: string | null;
}

/** A loop's frames side by side, in rows, on a canvas of its own. */
interface Sheet {
  readonly reel: Reel;
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly columns: number;
  /** Its clock is the frame shown, and past the last, none (slides). */
  readonly slide: Animation;
  /** Frames drawn so far. */
  done: number;
}

class Stage {
  readonly scene = new Scene();
  readonly views = new Set<StageView>();
  private readonly models = new Map<MascotId, Promise<Model | null>>();
  reduced = reducedMotion.matches;
  /** Nobody watches the hub (out of focus): every mascot holds still. */
  quiet = false;
  /** Nobody is at the hub, or on battery: mascots with nothing to do neither blink nor fidget. */
  calm = false;
  /** Every pace halved. */
  onBattery = false;
  private timer = 0;
  private timerAt = Infinity;
  private lost = false;
  private readonly edges = edges();
  /** Frames drawn, waiting for the beat. */
  private readonly ready = new Map<StageView, ImageBitmap | number>();
  /** Every view's sheets, the last used at the end. */
  private readonly shelf = new Map<Sheet, StageView>();
  /** Reel frames that may still be drawn on this beat. */
  reelFrames = 0;
  /** The main bundle's own (beat.ts), set by load.ts: this file has a copy that shares no timer with it. */
  atBeat = atBeat;

  constructor(
    readonly renderer: WebGLRenderer,
    environment: Texture,
  ) {
    this.scene.environment = environment;
    this.scene.environmentIntensity = 0.75;
    const key = new DirectionalLight(0xffffff, 1.6);
    key.position.set(-2, 4, 5);
    this.scene.add(key);
    // Every view's rig stays in the scene, hidden but for its own draw: left to the renderer, each draw would refresh
    // the world matrices of all of them. The light never moves; a view refreshes its own rig (draw).
    key.updateMatrixWorld();
    this.scene.matrixWorldAutoUpdate = false;
    this.scene.add(this.edges);

    renderer.domElement.addEventListener('webglcontextlost', () => {
      this.lost = true;
      this.stop();
      loading = Promise.resolve(null); // Mascots created from now on go straight to the SVG.
      for (const view of [...this.views]) view.onLost();
    });
    reducedMotion.addEventListener('change', () => {
      this.reduced = reducedMotion.matches;
      this.wake();
    });
    document.addEventListener('visibilitychange', () => (document.hidden ? this.stop() : this.wake()));
  }

  /** Set by the main bundle (presence.ts), at start and on every change. */
  setPresence(quiet: boolean, calm: boolean, onBattery: boolean): void {
    if (quiet === this.quiet && calm === this.calm && onBattery === this.onBattery) return;
    this.quiet = quiet;
    this.calm = calm;
    this.onBattery = onBattery;
    this.wake();
  }

  /** `large`: the mascot atop an open conversation, its reactions at the full rate. */
  attach(box: HTMLElement, canvas: HTMLCanvasElement, mind: Mind, model: Model, color: string, large: boolean, onLost: () => void): StageView {
    const view = new StageView(this, box, canvas, mind, model, color, large, onLost);
    this.views.add(view);
    this.wake();
    return view;
  }

  /** A mascot's model, loaded the first time a session wears it; null when it cannot be (the avatar keeps its picture). */
  model(id: MascotId): Promise<Model | null> {
    let model = this.models.get(id);
    if (!model) this.models.set(id, (model = this.load(id)));
    return model;
  }

  private async load(id: MascotId): Promise<Model | null> {
    try {
      const gltf = await new GLTFLoader().parseAsync((await modelBytes(id)).slice().buffer, '');
      const model = modelOf(id, gltf);
      await breathe();
      // Its shaders compile in the GPU process while the page keeps running (KHR_parallel_shader_compile), instead of
      // freezing it on the first frame.
      await Promise.all([model.rig, this.edges].map((o) => this.renderer.compileAsync(o, model.camera, this.scene)));
      return model;
    } catch (err) {
      console.warn(`Mascot ${id} unavailable:`, err);
      return null;
    }
  }

  /** Something changed (snapshot, event, resize, focus): look at every view now. */
  wake(): void {
    this.schedule(0);
  }

  /** The shared canvas only grows, so switching between view sizes never reallocates it. */
  fit(width: number, height: number): void {
    const canvas = this.renderer.domElement;
    if (canvas.width < width || canvas.height < height) this.renderer.setSize(Math.max(canvas.width, width), Math.max(canvas.height, height), false);
  }

  /** At most one timer, at the earliest time a view needs to run. */
  private schedule(delay: number): void {
    if (this.lost || document.hidden) return;
    const at = performance.now() + delay;
    if (this.timer && this.timerAt <= at) return;
    window.clearTimeout(this.timer);
    this.timerAt = at;
    this.timer = window.setTimeout(this.tick, delay);
  }

  /** `frame`: a drawing, or the number of a frame of its reel. */
  show(view: StageView, frame: ImageBitmap | number): void {
    const late = this.ready.get(view);
    if (typeof late === 'object') late.close();
    this.ready.set(view, frame);
    const t = performance.now();
    this.atBeat(this.showReady, t + untilBeat(t));
  }

  private readonly showReady = (): void => {
    for (const [view, frame] of this.ready) view.put(frame);
    this.ready.clear();
  };

  /** A sheet is used: it will be the last to go. */
  keep(sheet: Sheet, view: StageView): void {
    this.shelf.delete(sheet);
    this.shelf.set(sheet, view);
  }

  /** Whether a sheet of `pixels` has its place, made if need be. */
  makeRoom(pixels: number): boolean {
    const gone = leaving([...this.shelf].map(([sheet, owner]) => ({ sheet, owner, pixels: sheet.canvas.width * sheet.canvas.height, used: owner.uses(sheet) })), pixels);
    for (const { sheet, owner } of gone ?? []) owner.drop(sheet);
    return gone !== null;
  }

  forget(sheet: Sheet): void {
    this.shelf.delete(sheet);
  }

  private stop(): void {
    window.clearTimeout(this.timer);
    this.timer = 0;
    this.timerAt = Infinity;
  }

  private readonly tick = (): void => {
    this.timer = 0;
    this.timerAt = Infinity;
    const now = Date.now();
    const t = performance.now();
    let next = Infinity;
    this.reelFrames = REEL_FRAMES_A_BEAT;
    for (const view of this.views) next = Math.min(next, view.frame(now, t));
    if (next !== Infinity) this.schedule(Math.max(0, next - performance.now()));
  };
}

export type { Stage };

/** When to draw the frame of the beat after the one `t` draws for. */
const dueBefore = (t: number, fps: number): number => nextBeat(t + LEAD_MS, fps) - LEAD_MS;
/** Out of the box, which clips it. */
const ASIDE = 'translate(-1000%)';
/**
 * The places an element goes to by the clock of a paused animation, a millisecond each: writing a style instead, on each
 * beat, would have Chromium sort the layers of the whole window again.
 */
function slides(el: HTMLElement, places: string[]): Animation {
  const animation = el.animate([...places.map((transform) => ({ transform, easing: 'steps(1)' })), { transform: places[places.length - 1] }], { duration: places.length, fill: 'both' });
  animation.pause();
  return animation;
}
/** Halfway through its millisecond, where no rounding can show the next place. */
const slideTo = (slide: Animation, place: number): void => void (slide.currentTime = place + 0.5);
/** The number of the beat `t` draws for. */
const beatOf = (t: number): number => Math.floor(((t + LEAD_MS + SLACK_MS) * CALM_BEATS) / 1000);

/**
 * Props thrown off or dropped in from above fade at the edges instead of being cut: drawn last, over the whole view, it
 * only lowers what is there. A CSS mask would do the same, at the price of a pass of its own per mascot, each time the
 * window is drawn.
 */
function edges(): Mesh {
  const material = new ShaderMaterial({
    vertexShader: 'varying vec2 at; void main() { at = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `varying vec2 at; void main() {
      float top = min((1.0 - at.y) / 0.12, 1.0);
      float sides = min(min(at.x, 1.0 - at.x) / 0.08, 1.0);
      gl_FragColor = vec4(0.0, 0.0, 0.0, top * sides);
    }`,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    blending: CustomBlending,
    blendSrc: ZeroFactor,
    blendDst: SrcAlphaFactor,
    blendSrcAlpha: ZeroFactor,
    blendDstAlpha: SrcAlphaFactor,
  });
  const mesh = new Mesh(new PlaneGeometry(2, 2), material);
  mesh.renderOrder = 1000;
  mesh.frustumCulled = false;
  return mesh;
}

/** One mascot on screen: its own copy of the rig, animation mixer and tinted body. */
export class StageView {
  private readonly root: Object3D;
  private readonly mixer: AnimationMixer;
  private readonly ctx: ImageBitmapRenderingContext;
  private readonly actions = new Map<Clip, AnimationAction>();
  private readonly bones = new Map<string, Object3D>();
  private skeleton: Skeleton | null = null;
  private tint: MeshStandardMaterial | null = null;
  private readonly visibility: IntersectionObserver;
  private readonly resize: ResizeObserver;
  private current: AnimationAction | null = null;
  private serial = -1;
  private sweat: 'off' | 'moving' | 'still' = 'off';
  private blinked = 0;
  private hat: Hat | null = null;
  private blueprint = false;
  private visible = false;
  private disposed = false;
  /** The canvas needs a frame even at rest: first draw, new size, a hat changed. */
  private dirty = true;
  /** Key of the still frame on the canvas; empty while animating. */
  private drawn = '';
  /** Frames are drawn until then even at rest: a crossfade or a blink is finishing. */
  private settleUntil = 0;
  private nextAt = 0;
  private last = 0;
  /** Latest frame sent: a bitmap that resolves after a newer one is dropped. */
  private sent = 0;
  private readonly sheets = new Map<string, Sheet>();
  /** The key of the loop playing, in `sheets` once it has one; empty when there is none. */
  private loop = '';
  /** The reel playing: the frame it was on at a beat (beatOf). */
  private rolling: { sheet: Sheet; clip: Clip; frame: number; beat: number } | null = null;
  /** The sheet in the box, and whether it shows rather than the live canvas. */
  private slid: Sheet | null = null;
  private onReel = false;
  private aside: Animation | null = null;
  /** Nothing to loop for now: the sheet leaves the page once the live canvas shows. */
  private idle = false;

  /** `box` clips the live canvas and the reel beside it. */
  constructor(
    private readonly stage: Stage,
    private readonly box: HTMLElement,
    private readonly canvas: HTMLCanvasElement,
    private readonly mind: Mind,
    private readonly model: Model,
    color: string,
    private readonly large: boolean,
    readonly onLost: () => void,
  ) {
    const ctx = canvas.getContext('bitmaprenderer');
    if (!ctx) throw new Error('bitmaprenderer canvas unavailable');
    this.ctx = ctx;
    this.root = clone(model.rig);
    this.root.visible = false;
    stage.scene.add(this.root);
    this.root.traverse((o) => {
      this.bones.set(o.name, o);
      if (!(o instanceof Mesh)) return;
      o.frustumCulled = false; // Jumps and thrown props leave the bind-pose bounds.
      // Every part shares one skin: one skeleton updated once per render instead of one per primitive.
      if (o instanceof SkinnedMesh) o.skeleton = this.skeleton ??= o.skeleton;
      const material = o.material as MeshStandardMaterial;
      if (material.name !== model.recolor) return;
      this.tint ??= material.clone();
      this.tint.color.set(color);
      o.material = this.tint;
    });
    this.mixer = new AnimationMixer(this.root);

    this.visibility = new IntersectionObserver((entries) => {
      this.visible = entries[entries.length - 1].isIntersecting; // The latest of a batch wins.
      if (this.visible) stage.wake();
    });
    this.visibility.observe(box);
    this.resize = new ResizeObserver(([entry]) => {
      const box = entry.devicePixelContentBoxSize?.[0];
      const width = Math.round(box?.inlineSize ?? entry.contentRect.width * devicePixelRatio);
      const height = Math.round(box?.blockSize ?? entry.contentRect.height * devicePixelRatio);
      if (width === canvas.width && height === canvas.height) return;
      canvas.width = width;
      canvas.height = height;
      this.dropAll();
      this.drawn = '';
      this.dirty = true;
      stage.wake();
    });
    this.resize.observe(canvas, { box: 'device-pixel-content-box' });
  }

  wake(): void {
    this.stage.wake();
  }

  dispose(): void {
    this.disposed = true;
    this.dropAll();
    this.aside?.cancel(); // Its canvas stays, for the next mascot.
    this.visibility.disconnect();
    this.resize.disconnect();
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.root);
    this.stage.scene.remove(this.root);
    this.skeleton?.dispose();
    this.tint?.dispose();
    this.stage.views.delete(this);
  }

  /** Advances and draws this view if due; returns when it next needs to run (performance clock), Infinity if never. */
  frame(now: number, t: number): number {
    if (!this.visible || this.canvas.width === 0 || this.canvas.height === 0) return Infinity;
    const { quiet, calm } = this.stage;
    const pose = this.mind.pose(now, quiet || calm);
    const dressed = this.dress(pose);
    // Closed, reduced motion or nobody watching: one frame per change, of the base loop. Out of focus the mind is
    // still checked once a second, as at rest: a worker done or dozing off shows on the next still frame.
    if (pose.still || this.stage.reduced || quiet) {
      this.idle = true;
      const clip = pose.still ? pose.clip : pose.base;
      const key = `${clip}|${pose.hat}|${pose.blueprint}|${this.canvas.width}x${this.canvas.height}`;
      if (key !== this.drawn) {
        this.pin(clip);
        this.draw();
        this.drawn = key;
      }
      return pose.still || this.stage.reduced ? Infinity : t + REST_CHECK_MS;
    }
    this.drawn = '';
    if (this.dirty || dressed) {
      this.dirty = false;
      this.settle(t, 0);
      this.nextAt = 0;
    }
    // A Clawd at rest holds a still pose; one-shots, blinks and work loops move.
    const resting = REST.has(pose.clip);
    this.idle = resting;
    if (resting) this.loop = '';
    if (pose.serial !== this.serial) {
      this.serial = pose.serial;
      this.start(pose, resting, t);
    }
    this.overlay(pose.sweat, resting, t);
    const blinks = resting && calm ? this.blinked : this.mind.blinks(now);
    if (blinks !== this.blinked) {
      this.blinked = blinks;
      if (!this.model.expressions.has(pose.clip)) {
        // Not clamped: once over it lets go of the eyes, or it would flatten the next expression.
        this.play(this.action('eyes_blink'), 1, false);
        this.settle(t, CLIPS.eyes_blink.duration / this.mind.speed);
      }
    }
    if (resting && t >= this.settleUntil) {
      // Coming to rest: one last frame with the move run to its end, even if the timer fired late or the view was
      // off screen meanwhile; then the next move starts from here, not from a long dt.
      if (this.last) {
        this.mixer.update((t - this.last) / 1000);
        this.release();
        this.draw();
        this.last = 0;
      }
      // On the beat, as everything that moves. Calm, a blink stays due: it waits for someone to come back.
      return dueBefore(t + (calm ? REST_CHECK_MS : Math.max(0, Math.min(REST_CHECK_MS, this.mind.nextChange(now) - now))), CALM_BEATS);
    }
    if (t < this.nextAt - SLACK_MS) return this.nextAt;
    const loop = !resting && pose.reps === Infinity && t >= this.settleUntil;
    const key = `${pose.clip}|${pose.hat}|${pose.blueprint}|${pose.sweat}`;
    this.loop = loop ? key : '';
    const sheet = this.sheets.get(this.loop);
    this.nextAt = dueBefore(t, frameRate(pose.clip, this.large, pose.reps !== Infinity, this.stage.onBattery));
    if (sheet && sheet.done === sheet.reel.frames) {
      this.roll(sheet, pose.clip, t);
      return this.nextAt;
    }
    this.unroll();
    const dt = this.last ? Math.min(MAX_STEP_S, (t - this.last) / 1000) : 0;
    this.last = t;
    this.mixer.update(dt);
    this.release();
    this.draw();
    if (loop && t >= this.settleUntil + REEL_AFTER_MS && this.stage.reelFrames > 0) {
      const filling = sheet ?? this.newSheet(key, pose);
      if (filling) this.fill(filling, pose.clip);
    }
    return this.nextAt;
  }

  /** An empty sheet for a loop; null when it is one to draw live. */
  private newSheet(key: string, pose: Pose): Sheet | null {
    const { width, height } = this.canvas;
    // A model without the clip plays another in its place (action), of another length.
    const reel = this.model.clips.has(pose.clip) ? reelOf(pose.clip, this.mind.speed, pose.sweat) : null;
    const columns = reel && columnsOf(reel.frames, width, height);
    if (!reel || !columns) return null;
    const rows = Math.ceil(reel.frames / columns);
    if (!this.stage.makeRoom(columns * width * rows * height)) return null;
    const canvas = document.createElement('canvas');
    canvas.className = 'clawd-reel';
    canvas.width = columns * width;
    canvas.height = rows * height;
    canvas.style.width = `${canvas.width / devicePixelRatio}px`;
    canvas.style.height = `${canvas.height / devicePixelRatio}px`;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const at = (frame: number) => `translate(${(-(frame % columns) * width) / devicePixelRatio}px, ${(-Math.floor(frame / columns) * height) / devicePixelRatio}px)`;
    const slide = slides(canvas, [...Array.from({ length: reel.frames }, (_, frame) => at(frame)), ASIDE]);
    slideTo(slide, reel.frames);
    const sheet: Sheet = { reel, canvas, ctx, columns, slide, done: 0 };
    this.sheets.set(key, sheet);
    this.stage.keep(sheet, this);
    return sheet;
  }

  /** Draws the next frames of a sheet, then puts the live loop back where it was. */
  private fill(sheet: Sheet, clip: Clip): void {
    const { width, height } = this.canvas;
    const loop = this.action(clip);
    const sweat = this.sweat === 'moving' ? this.action('sweat_overlay') : null;
    const live = { clip: loop.time, sweat: sweat?.time ?? 0 };
    for (; sheet.done < sheet.reel.frames && this.stage.reelFrames > 0; sheet.done++, this.stage.reelFrames--) {
      this.moveTo(momentOf(sheet.reel, clip, sheet.done), loop, sweat);
      this.mixer.update(0);
      this.render();
      const source = this.stage.renderer.domElement;
      const x = (sheet.done % sheet.columns) * width;
      const y = Math.floor(sheet.done / sheet.columns) * height;
      // On a canvas this large the copy stays in the GPU.
      sheet.ctx.drawImage(source, 0, source.height - height, width, height, x, y, width, height);
    }
    this.moveTo(live, loop, sweat);
  }

  private moveTo(at: { clip: number; sweat: number }, loop: AnimationAction, sweat: AnimationAction | null): void {
    loop.time = at.clip;
    if (sweat) sweat.time = at.sweat;
  }

  /** Shows the reel's frame of this beat, from the one the live loop was on. */
  private roll(sheet: Sheet, clip: Clip, t: number): void {
    const beat = beatOf(t);
    if (this.rolling?.sheet !== sheet) {
      const at = { clip: this.action(clip).time, sweat: this.sweat === 'moving' ? this.action('sweat_overlay').time : 0 };
      this.rolling = { sheet, clip, frame: frameAt(sheet.reel, clip, at), beat: this.last ? beatOf(this.last) : beat };
      this.stage.keep(sheet, this);
    }
    this.last = t;
    this.sent++; // A live frame still on its way is late.
    this.stage.show(this, this.frameOf(this.rolling, beat));
  }

  private frameOf(rolling: NonNullable<StageView['rolling']>, beat: number): number {
    return (rolling.frame + Math.max(0, beat - rolling.beat)) % rolling.sheet.reel.frames;
  }

  /** The live loop takes over from the frame the reel was on. */
  private unroll(): void {
    if (!this.rolling) return;
    const { sheet, clip } = this.rolling;
    this.moveTo(momentOf(sheet.reel, clip, this.frameOf(this.rolling, beatOf(this.last))), this.action(clip), this.sweat === 'moving' ? this.action('sweat_overlay') : null);
    this.rolling = null;
  }

  /** Off screen, none is: what shows there then is the last live frame, until the view comes back. */
  uses(sheet: Sheet): boolean {
    return this.visible && (this.slid === sheet || this.rolling?.sheet === sheet || this.sheets.get(this.loop) === sheet);
  }

  drop(sheet: Sheet): void {
    for (const [key, known] of this.sheets) if (known === sheet) this.sheets.delete(key);
    if (this.rolling?.sheet === sheet) this.unroll();
    if (this.slid === sheet) {
      this.slid = null;
      if (this.onReel) this.stepAside(false);
    }
    sheet.slide.cancel();
    sheet.canvas.remove();
    sheet.canvas.width = 0; // Its memory goes now, not with the next garbage collection.
    this.stage.forget(sheet);
  }

  private dropAll(): void {
    for (const sheet of [...this.sheets.values()]) this.drop(sheet);
  }

  private action(clip: Clip): AnimationAction {
    let action = this.actions.get(clip);
    if (!action) {
      const source = this.model.clips.get(clip) ?? this.model.clips.get('idle_breathe');
      if (!source) throw new Error(`mascot model: no clip ${clip}`);
      action = this.mixer.clipAction(source);
      this.actions.set(clip, action);
    }
    return action;
  }

  /** Keeps drawing for `seconds` (plus a frame), so a move at rest ends on screen. */
  private settle(t: number, seconds: number): void {
    this.settleUntil = Math.max(this.settleUntil, t + seconds * 1000 + 1000 / SLOWEST_FPS);
  }

  /** From the base loop to a one-shot (or back), crossfaded; loops start at the worker's own phase, rest poses hold. */
  private start(pose: Pose, resting: boolean, t: number): void {
    this.unroll();
    const next = this.action(pose.clip);
    const once = pose.reps !== Infinity;
    const prev = this.current;
    this.play(next, pose.reps);
    if (resting) {
      next.time = STILL_AT[pose.clip] ?? 0;
      next.paused = true;
    } else if (!once) {
      next.time = this.mind.phase * next.getClip().duration;
    }
    const fade = once ? SHOT_FADE_S : BASE_FADE_S;
    if (prev && prev !== next) prev.crossFadeTo(next, fade, false);
    this.current = next;
    this.settle(t, fade);
  }

  /** By default a one-shot holds its last frame until the base takes over. */
  private play(action: AnimationAction, reps: number, clamp = reps !== Infinity): void {
    action.reset();
    action.setLoop(reps === 1 ? LoopOnce : LoopRepeat, reps);
    action.clampWhenFinished = clamp;
    action.timeScale = this.mind.speed;
    action.play();
  }

  /** The sweat drop runs over whatever plays; on a Clawd at rest it stays put on its temple. */
  private overlay(on: boolean, resting: boolean, t: number): void {
    const want = !on ? 'off' : resting ? 'still' : 'moving';
    if (want === this.sweat) return;
    this.unroll();
    const sweat = this.action('sweat_overlay');
    if (want === 'off') {
      sweat.fadeOut(OVERLAY_FADE_S);
    } else {
      if (this.sweat === 'off') {
        this.play(sweat, Infinity);
        sweat.fadeIn(OVERLAY_FADE_S);
      }
      sweat.paused = want === 'still';
      if (want === 'still') sweat.time = SWEAT_STILL_AT;
    }
    this.sweat = want;
    this.settle(t, OVERLAY_FADE_S);
  }

  /** Hats and the blueprint are static props: their bones are only scaled in or out. True when one changed. */
  private dress(pose: Pose): boolean {
    const changed = pose.hat !== this.hat || pose.blueprint !== this.blueprint;
    if (pose.hat !== this.hat) {
      if (this.hat) this.bones.get(HAT_BONES[this.hat])?.scale.setScalar(0);
      if (pose.hat) this.bones.get(HAT_BONES[pose.hat])?.scale.setScalar(1);
      this.hat = pose.hat;
    }
    if (pose.blueprint !== this.blueprint) {
      this.bones.get('prop_blueprint')?.scale.setScalar(pose.blueprint ? 1 : 0);
      this.blueprint = pose.blueprint;
    }
    return changed;
  }

  /** Freezes the pose on one frame of `clip`; the next animated pose crossfades from it. */
  private pin(clip: Clip): void {
    this.mixer.stopAllAction();
    this.rolling = null;
    this.loop = '';
    this.sweat = 'off';
    const action = this.action(clip);
    action.reset();
    action.time = STILL_AT[clip] ?? 0;
    action.paused = true;
    action.play();
    this.mixer.update(0);
    this.current = action;
    this.serial = -1;
    this.last = 0;
  }

  /** Stops what has faded out or finished, so the mixer only walks live actions. */
  private release(): void {
    for (const action of this.actions.values()) {
      if (action !== this.current && !action.enabled && action.isScheduled()) action.stop();
    }
  }

  put(frame: ImageBitmap | number): void {
    if (typeof frame === 'number') {
      const sheet = this.rolling?.sheet;
      if (!sheet) return;
      // Here and not when the loop starts: on the beat, it costs no image of its own.
      if (this.slid !== sheet) {
        this.slid?.canvas.remove();
        this.slid = sheet;
        this.box.append(sheet.canvas);
      }
      slideTo(sheet.slide, frame);
      if (!this.onReel) this.stepAside(true);
      return;
    }
    if (this.disposed) return frame.close();
    this.ctx.transferFromImageBitmap(frame);
    if (this.onReel) {
      this.stepAside(false);
      if (this.slid) slideTo(this.slid.slide, this.slid.reel.frames);
    }
    if (this.idle && this.slid) {
      this.slid.canvas.remove();
      this.slid = null;
    }
  }

  /** The live canvas leaves the box to the reel, or takes it back. */
  private stepAside(aside: boolean): void {
    this.onReel = aside;
    this.aside ??= slides(this.canvas, ['translate(0)', ASIDE]);
    slideTo(this.aside, aside ? 1 : 0);
  }

  private draw(): void {
    this.render();
    const { width, height } = this.canvas;
    // The viewport sits at the bottom-left of the shared canvas; bitmap coordinates start at the top. The snapshot
    // is taken now, before the next view draws over the shared canvas.
    const source = this.stage.renderer.domElement;
    const frame = ++this.sent;
    createImageBitmap(source, 0, source.height - height, width, height).then(
      (bitmap) => {
        if (this.disposed || frame !== this.sent) bitmap.close();
        else this.stage.show(this, bitmap);
      },
      () => undefined, // Context lost meanwhile: that handler switches the mascots to SVG; this frame just goes.
    );
  }

  private render(): void {
    const { renderer, scene } = this.stage;
    const { camera } = this.model;
    const { width, height } = this.canvas;
    this.stage.fit(width, height);
    renderer.setViewport(0, 0, width, height);
    renderer.setScissor(0, 0, width, height);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    this.root.visible = true;
    this.root.updateMatrixWorld();
    renderer.render(scene, camera);
    this.root.visible = false;
  }
}

let loading: Promise<Stage | null> | null = null;

/** Lets the hub handle input between the steps of setting up the stage. */
const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** PMREMGenerator internals reached below (three is pinned to 0.186.x). */
interface PmremInternals {
  _setSize(size: number): void;
  _allocateTargets(): WebGLRenderTarget;
  _blurMaterial: Material;
  _ggxMaterial: Material;
  _lodMeshes: Mesh[];
}

/**
 * The room light reflected on the mascot, prefiltered. Its shaders (a 256-sample GGX loop the D3D compiler unrolls)
 * would freeze the page for most of a second if compiled on first use: they are compiled in the GPU process first,
 * against the same render target, while the page keeps running.
 */
async function roomLight(renderer: WebGLRenderer): Promise<Texture> {
  const pmrem = new PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  try {
    await precompile(renderer, pmrem, room);
  } catch (err) {
    console.warn('Clawd: room light compiled on first use instead:', err); // three changed these internals.
  }
  const texture = pmrem.fromScene(room, 0.04).texture;
  pmrem.dispose();
  return texture;
}

async function precompile(renderer: WebGLRenderer, pmrem: PMREMGenerator, room: Scene): Promise<void> {
  const internals = pmrem as unknown as PmremInternals;
  const camera = new OrthographicCamera();
  internals._setSize(256); // fromScene's default size: it reuses these materials.
  const target = internals._allocateTargets();
  // The same programs fromScene will ask for: its plane geometry, its background box, its target's colour space.
  const plane = internals._lodMeshes[0].geometry;
  const background = new Mesh(new BoxGeometry(), new MeshBasicMaterial({ side: BackSide, depthWrite: false, depthTest: false }));
  renderer.setRenderTarget(target);
  const compiling = [room, background, new Mesh(plane, internals._blurMaterial), new Mesh(plane, internals._ggxMaterial)].map((object) => renderer.compileAsync(object, camera));
  renderer.setRenderTarget(null);
  await Promise.all(compiling);
  target.dispose();
  background.geometry.dispose();
  background.material.dispose();
}

/** Clawd comes with the stage; every other model in its own file, fetched the first time a session wears it. */
function modelBytes(id: MascotId): Promise<Uint8Array> {
  if (id === 'clawd') return Promise.resolve(glb);
  return new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = `mascot-${id}.js`;
    el.addEventListener('load', () => {
      const bytes = window.hubMascots?.[id];
      if (bytes) resolve(bytes);
      else reject(new Error(`mascot-${id}.js set no model`));
    });
    el.addEventListener('error', () => reject(new Error(`mascot-${id}.js unavailable`)));
    document.head.append(el);
  });
}

function modelOf(id: MascotId, gltf: GLTF): Model {
  const rig = gltf.scene.children.find((o) => o.name.endsWith('_Rig'));
  const camera = gltf.cameras[0];
  if (!rig || !(camera instanceof PerspectiveCamera)) throw new Error(`${id}.glb: rig or cam_card missing`);
  camera.removeFromParent(); // A root camera has its world matrix refreshed at each render.
  const clips = new Map(gltf.animations.map((clip) => [clip.name, clip]));
  const missing = Object.keys(CLIPS).filter((name) => !clips.has(name));
  if (missing.length > 0) console.warn(`${id}.glb: clips missing: ${missing.join(', ')}`);
  // Clawd blinks over every clip, as it always has: its blink only closes the eyes it has.
  return { rig, camera, clips, expressions: id === 'clawd' ? new Set() : expressions(clips), recolor: RECOLOR[id] };
}

function expressions(clips: Map<string, AnimationClip>): Set<string> {
  const blink = clips.get('eyes_blink')?.tracks ?? [];
  const found = new Set<string>();
  for (const [name, clip] of clips) {
    for (const closing of blink) {
      const size = closing.getValueSize();
      const track = clip.tracks.find((t) => t.name === closing.name);
      // The face open, as the blink starts from it.
      if (track?.values.some((v, i) => Math.abs(v - closing.values[i % size]) > 1e-3)) found.add(name);
    }
  }
  return found;
}

/** The shared stage, or null when WebGL or Clawd's model is unavailable (the avatars then keep their SVG). */
export function clawdStage(): Promise<Stage | null> {
  return (loading ??= (async () => {
    let renderer: WebGLRenderer | null = null;
    try {
      renderer = new WebGLRenderer({ alpha: true, antialias: true, powerPreference: 'low-power' });
      renderer.setPixelRatio(1); // Views size themselves in device pixels.
      renderer.setScissorTest(true);
      renderer.setClearColor(0x000000, 0);
      const stage = new Stage(renderer, await roomLight(renderer));
      await breathe();
      if (!(await stage.model('clawd'))) throw new Error('clawd.glb unusable');
      return stage;
    } catch (err) {
      console.warn('Clawd 3D unavailable, SVG mascots instead:', err);
      renderer?.dispose(); // Its WebGL context goes too: nothing will draw with it.
      renderer?.forceContextLoss();
      return null;
    }
  })());
}
