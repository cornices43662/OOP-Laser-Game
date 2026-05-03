const CV = document.getElementById('gc');
const cx = CV.getContext('2d');
const W = CV.width, H = CV.height;
let raf = null, game = null;

// ─────────────────────────────────────────────
// AUDIO ENGINE
// Generates all sounds procedurally using the
// Web Audio API. No external sound files needed.
// ─────────────────────────────────────────────
class AudioEngine {
  constructor() {
    this.ctx    = null;
    this.master = null;
    this.muted  = false;
    this.vol    = 0.7;
  }

  // Lazily creates AudioContext on first user gesture
  init() {
    if (this.ctx) return;
    this.ctx    = new (window.AudioContext || window.webkitAudioContext)();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.vol;
    this.master.connect(this.ctx.destination);
  }

  resume() {
    if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
  }

  setVol(v) {
    this.vol = v;
    if (this.master) this.master.gain.value = this.muted ? 0 : v;
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.master) this.master.gain.value = this.muted ? 0 : this.vol;
    return this.muted;
  }

  // Low-level: oscillator burst
  _osc(type, freq, endFreq, startGain, endGain, dur, startTime) {
    if (!this.ctx || this.muted) return;
    const t = startTime || this.ctx.currentTime;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (endFreq !== null) o.frequency.exponentialRampToValueAtTime(endFreq, t + dur);
    g.gain.setValueAtTime(startGain, t);
    g.gain.exponentialRampToValueAtTime(endGain, t + dur);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + dur + 0.01);
  }

  // Low-level: white noise burst (fizzle effect)
  _noise(startGain, dur, filterFreq) {
    if (!this.ctx || this.muted) return;
    const t   = this.ctx.currentTime;
    const buf = this.ctx.createBuffer(1, this.ctx.sampleRate * dur, this.ctx.sampleRate);
    const d   = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(startGain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = filterFreq || 800;
    f.Q.value = 1.5;
    src.connect(f); f.connect(g); g.connect(this.master);
    src.start(t); src.stop(t + dur + 0.01);
  }

  // ── Public sound events ──

  fire() {
    this.init(); this.resume();
    this._osc('sawtooth', 1200, 200, 0.3, 0.001, 0.18);
    this._osc('square',    900, 300, 0.1, 0.001, 0.18);
  }

  bounce(bounceCount) {
    this.init(); this.resume();
    // Pitch rises with each bounce for satisfying escalation
    const freq = Math.min(300 + bounceCount * 40, 1800);
    this._osc('sine',   freq,       freq * 1.6, 0.25, 0.001, 0.08);
    this._osc('square', freq * 0.5, freq,       0.08, 0.001, 0.06);
  }

  targetHit() {
    this.init(); this.resume();
    const t     = this.ctx.currentTime;
    const notes = [523, 659, 784, 1047]; // C5, E5, G5, C6
    notes.forEach((f, i) => {
      this._osc('sine',     f,     f * 1.02, 0.2,  0.001, 0.5, t + i * 0.07);
      this._osc('triangle', f * 2, f * 2,    0.05, 0.001, 0.3, t + i * 0.07);
    });
  }

  dissipate() {
    this.init(); this.resume();
    this._osc('sawtooth', 400, 60, 0.15, 0.001, 0.35);
    this._noise(0.08, 0.4, 600);
  }
}

const audio = new AudioEngine();

// Volume slider
document.getElementById('vsl').addEventListener('input', function () {
  audio.init();
  audio.setVol(parseInt(this.value) / 100);
});

// Mute button
document.getElementById('mute').addEventListener('click', function () {
  audio.init();
  const m = audio.toggleMute();
  this.textContent = m ? '🔇' : '🔊';
});


// ─────────────────────────────────────────────
// PHYSICS HELPERS
// Pure ray-vs-segment math for CCD collision.
// ─────────────────────────────────────────────

/**
 * Ray-segment intersection.
 * Ray: origin (ox, oy) + direction (dx, dy)
 * Segment: from (ax, ay) to (bx, by)
 * Returns t (distance along ray) if hit, or null.
 */
function raySegment(ox, oy, dx, dy, ax, ay, bx, by) {
  const ex = bx - ax, ey = by - ay;
  const den = dx * ey - dy * ex;
  if (Math.abs(den) < 1e-10) return null; // parallel — no hit
  const t = ((ax - ox) * ey - (ay - oy) * ex) / den;
  const u = ((ax - ox) * dy - (ay - oy) * dx) / den;
  if (t > 1e-6 && u >= -1e-6 && u <= 1 + 1e-6) return t;
  return null;
}

/**
 * Build a flat list of collidable segments from rects + screen edges.
 * Each segment stores a surface normal and type.
 * Call once per level — stored on the Level object.
 */
function buildSegments(rects) {
  const s = [];

  // Screen boundary edges (normals point inward so ball stays inside)
  s.push({ ax: 0, ay: 0,  bx: W, by: 0,  nx: 0,  ny: 1,  type: 'edge' }); // top
  s.push({ ax: 0, ay: H,  bx: W, by: H,  nx: 0,  ny: -1, type: 'edge' }); // bottom
  s.push({ ax: 0, ay: 0,  bx: 0, by: H,  nx: 1,  ny: 0,  type: 'edge' }); // left
  s.push({ ax: W, ay: 0,  bx: W, by: H,  nx: -1, ny: 0,  type: 'edge' }); // right

  // Rect faces — normals point outward from each rectangle
  for (const r of rects) {
    const { x, y, w, h, type } = r;
    s.push({ ax: x,     ay: y,     bx: x + w, by: y,     nx: 0,  ny: -1, type }); // top
    s.push({ ax: x,     ay: y + h, bx: x + w, by: y + h, nx: 0,  ny: 1,  type }); // bottom
    s.push({ ax: x,     ay: y,     bx: x,     by: y + h, nx: -1, ny: 0,  type }); // left
    s.push({ ax: x + w, ay: y,     bx: x + w, by: y + h, nx: 1,  ny: 0,  type }); // right
  }

  return s;
}

/**
 * Find the nearest intersection along a ray.
 * Returns { t, nx, ny, type } or null.
 */
function castRay(ox, oy, dx, dy, segs) {
  let best = null, bt = Infinity;
  for (const s of segs) {
    const t = raySegment(ox, oy, dx, dy, s.ax, s.ay, s.bx, s.by);
    if (t !== null && t < bt) { bt = t; best = { t, nx: s.nx, ny: s.ny, type: s.type }; }
  }
  return best;
}


// ─────────────────────────────────────────────
// RECT CLASS
// Represents a wall obstacle or the target.
// ─────────────────────────────────────────────
class Rect {
  /**
   * @param {number} x      - Left edge (pixels)
   * @param {number} y      - Top edge (pixels)
   * @param {number} w      - Width (pixels)
   * @param {number} h      - Height (pixels)
   * @param {string} type   - 'wall' or 'target'
   */
  constructor(x, y, w, h, type) {
    this.x = x; this.y = y;
    this.w = w; this.h = h;
    this.type = type;
  }

  /**
   * Render this rect onto the canvas.
   * @param {boolean} lit - Pass true when target has been hit
   */
  draw(lit) {
    const { x, y, w, h, type } = this;

    if (type === 'wall') {
      // Purple grid-textured block
      cx.fillStyle   = '#1a1030';
      cx.strokeStyle = '#7733cc';
      cx.lineWidth   = 1.5;
      cx.beginPath(); cx.rect(x, y, w, h); cx.fill(); cx.stroke();

      cx.strokeStyle = '#2a1845'; cx.lineWidth = 0.5;
      for (let i = 12; i < w; i += 12) {
        cx.beginPath(); cx.moveTo(x + i, y); cx.lineTo(x + i, y + h); cx.stroke();
      }
      for (let i = 12; i < h; i += 12) {
        cx.beginPath(); cx.moveTo(x, y + i); cx.lineTo(x + w, y + i); cx.stroke();
      }

      cx.strokeStyle = '#9955ee44'; cx.lineWidth = 1;
      cx.beginPath(); cx.rect(x + 2, y + 2, w - 4, h - 4); cx.stroke();

    } else if (type === 'target') {
      // Off = dark green, On = glowing bright green
      if (lit) { cx.shadowColor = '#00ff88'; cx.shadowBlur = 30; }
      cx.fillStyle   = lit ? '#003322' : '#060e08';
      cx.strokeStyle = lit ? '#00ff88' : '#0d3320';
      cx.lineWidth   = 2;
      cx.beginPath(); cx.rect(x, y, w, h); cx.fill(); cx.stroke();
      cx.shadowBlur  = 0;

      // Concentric inner rings
      for (let i = 1; i <= 3; i++) {
        const ins = i * 6;
        const a   = lit ? (4 - i) / 4 * 0.5 : 0.04;
        cx.strokeStyle = lit ? `rgba(0,255,136,${a})` : `rgba(0,80,40,${a})`;
        cx.lineWidth = 1;
        cx.beginPath(); cx.rect(x + ins, y + ins, w - ins * 2, h - ins * 2); cx.stroke();
      }

      cx.font          = 'bold 9px Orbitron';
      cx.textAlign     = 'center';
      cx.textBaseline  = 'middle';
      cx.fillStyle     = lit ? '#00ff88' : '#0d3320';
      if (lit) { cx.shadowColor = '#00ff88'; cx.shadowBlur = 8; }
      cx.fillText('TARGET', x + w / 2, y + h / 2);
      cx.shadowBlur = 0;
    }
  }
}


// ─────────────────────────────────────────────
// BALL CLASS
// The laser orb. Uses ray-cast CCD so it never
// tunnels through thin walls regardless of speed.
// ─────────────────────────────────────────────
class Ball {
  /**
   * @param {number} x  - Start position X
   * @param {number} y  - Start position Y
   * @param {number} dx - Normalized direction X
   * @param {number} dy - Normalized direction Y
   */
  constructor(x, y, dx, dy) {
    this.x  = x; this.y  = y;
    this.dx = dx; this.dy = dy;

    this.speed      = 5;    // pixels moved per step — increase to go faster
    this.trail      = [];   // [{x, y, b}] history for trail rendering
    this.bounces    = 0;
    this.maxBounces = 28;   // laser dies after this many bounces
    this.alive      = true;
    this.won        = false;
    this.ticksLeft  = 2000; // failsafe: kills ball if stuck
    this.lastBounce = -1;   // tracks last bounce index to avoid double sounds
  }

  /**
   * Advance ball by one speed unit.
   * Handles all reflections within that distance using CCD.
   * @param {Array} segs - Segment list from buildSegments()
   */
  step(segs) {
    if (!this.alive) return;

    // Record position for trail
    this.trail.push({ x: this.x, y: this.y, b: this.bounces });
    if (this.trail.length > 150) this.trail.shift();

    let dist  = this.speed;
    let iters = 0;

    while (dist > 1e-4 && iters++ < 10) {
      const hit = castRay(this.x, this.y, this.dx, this.dy, segs);

      if (!hit || hit.t > dist + 1e-6) {
        // Nothing in range — move freely
        this.x += this.dx * dist;
        this.y += this.dy * dist;
        dist = 0;
        break;
      }

      // Move to just before the hit point
      const move = Math.max(0, hit.t - 0.5);
      this.x += this.dx * move;
      this.y += this.dy * move;
      dist   -= move;

      // Target hit — win condition
      if (hit.type === 'target') {
        this.alive = false; this.won = true; return;
      }

      // Reflect: v' = v - 2(v·n)n
      const dot  = this.dx * hit.nx + this.dy * hit.ny;
      this.dx   -= 2 * dot * hit.nx;
      this.dy   -= 2 * dot * hit.ny;

      // Renormalize to prevent floating-point drift
      const len  = Math.hypot(this.dx, this.dy) || 1;
      this.dx   /= len; this.dy /= len;

      // Push off surface to prevent re-hitting same wall next iteration
      this.x   += this.dx * 0.6;
      this.y   += this.dy * 0.6;
      dist      = Math.max(0, dist - 0.6);

      this.bounces++;

      // Play bounce sound once per bounce
      if (this.bounces !== this.lastBounce) {
        this.lastBounce = this.bounces;
        audio.bounce(this.bounces);
      }

      if (this.bounces >= this.maxBounces) { this.alive = false; return; }
    }

    if (--this.ticksLeft <= 0) this.alive = false;
  }

  /** Render the glowing orb and color-shifting trail. */
  draw() {
    const len = this.trail.length;

    // Trail segments — color shifts hue per bounce
    for (let i = 1; i < len; i++) {
      const t = this.trail[i], p = this.trail[i - 1];
      const a   = (i / len) * 0.9;
      const hue = this.won ? 150 : 180 + t.b * 18;
      cx.beginPath(); cx.moveTo(p.x, p.y); cx.lineTo(t.x, t.y);
      cx.strokeStyle = `hsla(${hue},100%,65%,${a})`;
      cx.lineWidth   = Math.max(1, 3.5 * (i / len));
      cx.shadowColor = `hsla(${hue},100%,70%,0.4)`; cx.shadowBlur = 5;
      cx.stroke(); cx.shadowBlur = 0;
    }

    // Orb
    if (this.alive || this.won) {
      const hue = this.won ? 150 : 180 + this.bounces * 18;
      cx.beginPath(); cx.arc(this.x, this.y, 5, 0, Math.PI * 2);
      cx.fillStyle   = `hsl(${hue},100%,70%)`;
      cx.shadowColor = `hsl(${hue},100%,70%)`; cx.shadowBlur = 16;
      cx.fill(); cx.shadowBlur = 0;

      // Outer glow ring
      cx.beginPath(); cx.arc(this.x, this.y, 10, 0, Math.PI * 2);
      cx.fillStyle = `hsla(${hue},100%,70%,0.1)`; cx.fill();
    }
  }
}


// ─────────────────────────────────────────────
// EMITTER CLASS
// The laser cannon at a fixed position.
// ─────────────────────────────────────────────
class Emitter {
  /**
   * @param {number} x     - Position X
   * @param {number} y     - Position Y
   * @param {number} angle - Starting angle in degrees
   */
  constructor(x, y, angle) {
    this.x = x; this.y = y; this.angle = angle;
  }

  draw() {
    cx.save();
    cx.translate(this.x, this.y);
    cx.rotate(this.angle * Math.PI / 180);
    cx.fillStyle   = '#e8c840';
    cx.strokeStyle = '#ffe060';
    cx.lineWidth   = 1.5;
    cx.beginPath();
    cx.moveTo(-12, -8); cx.lineTo(16, 0); cx.lineTo(-12, 8);
    cx.closePath(); cx.fill(); cx.stroke();
    cx.restore();

    cx.beginPath(); cx.arc(this.x, this.y, 20, 0, Math.PI * 2);
    cx.strokeStyle = '#e8c84030'; cx.lineWidth = 1; cx.stroke();

    cx.font      = '8px JetBrains Mono';
    cx.fillStyle = '#e8c84066';
    cx.textAlign = 'center';
    cx.fillText('EMITTER', this.x, this.y + 34);
  }
}


// ─────────────────────────────────────────────
// LEVEL CLASS
// One puzzle: emitter config + rect layout.
// ─────────────────────────────────────────────
class Level {
  /**
   * @param {number} id    - Level index (0-based)
   * @param {number} ex    - Emitter X
   * @param {number} ey    - Emitter Y
   * @param {number} angle - Emitter start angle (degrees)
   * @param {Rect[]} rects - All walls and the one target
   */
  constructor(id, ex, ey, angle, rects) {
    this.id      = id;
    this.emitter = new Emitter(ex, ey, angle);
    this.rects   = rects;
    this.segs    = buildSegments(rects); // pre-built for performance
  }
}


// ─────────────────────────────────────────────
// GAME CLASS
// Top-level controller: levels, input, loop.
// ─────────────────────────────────────────────
class Game {
  constructor() {
    this.lvs  = this.build();
    this.ci   = 0;      // current level index
    this.shots = 0;
    this.ball  = null;
    this.lit   = false; // true when target is activated
    this.won   = false;
    this.load(0);
  }

  /**
   * ── LEVEL DEFINITIONS ──
   * Add new levels here. Each level needs:
   *  - Emitter position (ex, ey) and start angle
   *  - An array of Rect objects (walls + exactly one 'target')
   *
   * Canvas is 660 x 430 pixels.
   * Rect args: (x, y, width, height, 'wall' | 'target')
   */
  build() {
    return [
      // Level 1 — Basic corridor
      new Level(0, 60, 215, -40, [
        new Rect(200, 80,  22, 280, 'wall'),
        new Rect(420, 80,  22, 200, 'wall'),
        new Rect(222, 80, 198,  22, 'wall'),
        new Rect(520, 180, 120, 90, 'target'),
      ]),

      // Level 2 — L-shape maze
      new Level(1, 60, 380, -30, [
        new Rect(160, 120,  22, 280, 'wall'),
        new Rect(160, 120, 220,  22, 'wall'),
        new Rect(358, 120,  22, 240, 'wall'),
        new Rect(480, 200,  22, 200, 'wall'),
        new Rect(358, 338, 122,  22, 'wall'),
        new Rect(502, 120, 140,  60, 'target'),
      ]),

      // Level 3 — Double corridor
      new Level(2, 60, 215, -20, [
        new Rect(180,  60,  22, 300, 'wall'),
        new Rect(350, 120,  22, 260, 'wall'),
        new Rect(180,  60, 170,  22, 'wall'),
        new Rect(520,  60,  22, 200, 'wall'),
        new Rect(350,  60, 170,  22, 'wall'),
        new Rect(372, 340, 148,  22, 'wall'),
        new Rect(522, 240, 110,  80, 'target'),
      ]),

      // Level 4 — Zigzag
      new Level(3, 60, 370, -25, [
        new Rect(140, 100,  22, 300, 'wall'),
        new Rect(140, 100, 200,  22, 'wall'),
        new Rect(318, 100,  22, 180, 'wall'),
        new Rect(318, 258, 200,  22, 'wall'),
        new Rect(496, 100,  22, 180, 'wall'),
        new Rect(340, 280, 176,  22, 'wall'),
        new Rect(430,  60, 100,  60, 'target'),
      ]),

      // Level 5 — Box with inner walls
      new Level(4, 330, 390, -90, [
        new Rect( 80,  60,  22, 320, 'wall'),
        new Rect( 80,  60, 240,  22, 'wall'),
        new Rect(558,  60,  22, 320, 'wall'),
        new Rect(320,  60, 240,  22, 'wall'),
        new Rect(200, 180,  22, 160, 'wall'),
        new Rect(440, 180,  22, 160, 'wall'),
        new Rect(200, 318, 240,  22, 'wall'),
        new Rect(270,  40, 120,  40, 'target'),
      ]),
    ];
  }

  get lv() { return this.lvs[this.ci]; }

  /** Load level by index, reset all state. */
  load(i) {
    if (raf) { cancelAnimationFrame(raf); raf = null; }
    this.ci    = i;
    this.shots = 0;
    this.ball  = null;
    this.lit   = false;
    this.won   = false;
    document.getElementById('asl').value       = this.lv.emitter.angle;
    document.getElementById('av').textContent  = this.lv.emitter.angle + '°';
    document.getElementById('bn').style.display = 'none';
    this.hud(); this.render();
  }

  /** Fire the laser ball in the aimed direction. */
  fire() {
    if (this.won) return;
    if (raf) { cancelAnimationFrame(raf); raf = null; }
    this.lit = false;
    this.shots++;

    const deg = parseInt(document.getElementById('asl').value);
    this.lv.emitter.angle = deg;
    const a   = deg * Math.PI / 180;

    this.ball = new Ball(
      this.lv.emitter.x, this.lv.emitter.y,
      Math.cos(a), Math.sin(a)
    );

    audio.fire();
    this.hud();
    document.getElementById('msg').className   = 'h';
    document.getElementById('msg').textContent = 'In flight...';

    const tick = () => {
      if (!this.ball) return;

      // 3 physics steps per frame = smoother at speed 5
      for (let s = 0; s < 3; s++) {
        if (this.ball.alive) this.ball.step(this.lv.segs);
        if (!this.ball.alive) break;
      }

      document.getElementById('BN').textContent = this.ball.bounces;

      // Check win
      if (this.ball.won && !this.lit) {
        this.lit = true; this.won = true;
        audio.targetHit();
        document.getElementById('msg').className   = 'w';
        document.getElementById('msg').textContent = '// TARGET ACTIVATED — LEVEL CLEAR //';
        if (this.ci < this.lvs.length - 1) document.getElementById('bn').style.display = '';
        this.hud();
      }

      this.render();

      if (this.ball.alive) {
        raf = requestAnimationFrame(tick);
      } else if (!this.ball.won) {
        audio.dissipate();
        document.getElementById('msg').className   = 'm';
        document.getElementById('msg').textContent = 'Laser dissipated — try a different angle!';
      }
    };

    raf = requestAnimationFrame(tick);
  }

  /** Update HUD counters and level progress dots. */
  hud() {
    document.getElementById('LN').textContent = this.ci + 1;
    document.getElementById('SN').textContent = this.shots;
    document.getElementById('BN').textContent = this.ball ? this.ball.bounces : 0;
    const d = document.getElementById('ldots');
    d.innerHTML = '';
    for (let i = 0; i < this.lvs.length; i++) {
      const el = document.createElement('div');
      el.className = 'ld' + (i < this.ci ? ' done' : i === this.ci ? ' active' : '');
      d.appendChild(el);
    }
  }

  drawBG() {
    cx.fillStyle = '#08080e'; cx.fillRect(0, 0, W, H);
    cx.strokeStyle = '#0c0c18'; cx.lineWidth = 1;
    for (let x = 0; x < W; x += 40) {
      cx.beginPath(); cx.moveTo(x, 0); cx.lineTo(x, H); cx.stroke();
    }
    for (let y = 0; y < H; y += 40) {
      cx.beginPath(); cx.moveTo(0, y); cx.lineTo(W, y); cx.stroke();
    }
  }

  render() {
    this.drawBG();
    for (const r of this.lv.rects) r.draw(this.lit && r.type === 'target');
    if (this.ball) this.ball.draw();
    this.lv.emitter.draw();
    if (this.lit) {
      cx.fillStyle = 'rgba(0,255,136,0.025)'; cx.fillRect(0, 0, W, H);
    }
  }
}


// ─────────────────────────────────────────────
// INIT & INPUT HANDLERS
// ─────────────────────────────────────────────
game = new Game();

// Angle slider
document.getElementById('asl').addEventListener('input', function () {
  const v = parseInt(this.value);
  document.getElementById('av').textContent = v + '°';
  game.lv.emitter.angle = v;
  game.render();
});

// Buttons
document.getElementById('bf').addEventListener('click', () => game.fire());

document.getElementById('br').addEventListener('click', () => {
  document.getElementById('msg').className   = 'h';
  document.getElementById('msg').textContent = 'Click canvas to aim \u2022 Ball bounces off everything!';
  game.load(game.ci);
});

document.getElementById('bn').addEventListener('click', () => {
  document.getElementById('msg').className   = 'h';
  document.getElementById('msg').textContent = 'Click canvas to aim \u2022 Ball bounces off everything!';
  game.load(game.ci + 1);
});

// Click canvas to aim toward that point
CV.addEventListener('click', e => {
  const r = CV.getBoundingClientRect();
  const a = Math.round(Math.atan2(
    e.clientY - r.top  - game.lv.emitter.y,
    e.clientX - r.left - game.lv.emitter.x
  ) * 180 / Math.PI);
  document.getElementById('asl').value      = a;
  document.getElementById('av').textContent = a + '°';
  game.lv.emitter.angle = a;
  game.render();
});
