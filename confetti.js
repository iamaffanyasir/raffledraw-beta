// Lightweight 2D confetti overlay.
const COLORS = ['#f2c14e', '#fff2b8', '#ff4d6d', '#8d5cf6', '#3a86ff', '#06d6a0', '#ff8fab', '#ffffff'];

export class Confetti {
  constructor(canvas) {
    this.c = canvas; this.ctx = canvas.getContext('2d'); this.parts = []; this.running = false;
    this.resize(); addEventListener('resize', () => this.resize());
  }
  resize() { this.dpr = Math.min(devicePixelRatio, 2); this.c.width = innerWidth * this.dpr; this.c.height = innerHeight * this.dpr; }

  burst() {
    const w = innerWidth, h = innerHeight;
    const spawn = (x, y, dirX, n) => {
      for (let i = 0; i < n; i++) {
        const a = (-Math.PI / 2) + dirX * (0.25 + Math.random() * 0.6) + (Math.random() - 0.5) * 0.4;
        const s = 9 + Math.random() * 13;
        this.parts.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, w: 7 + Math.random() * 8, h: 4 + Math.random() * 6,
          rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4, tilt: Math.random() * 6, vt: 0.05 + Math.random() * 0.15,
          color: COLORS[(Math.random() * COLORS.length) | 0], circle: Math.random() < 0.25, life: 0 });
      }
    };
    spawn(0, h, 1, 140); spawn(w, h, -1, 140);
    setTimeout(() => this.rain(160), 350);
    if (!this.running) { this.running = true; this.last = performance.now(); requestAnimationFrame(t => this.tick(t)); }
  }

  rain(n) {
    for (let i = 0; i < n; i++) this.parts.push({ x: Math.random() * innerWidth, y: -20 - Math.random() * innerHeight * 0.5, vx: (Math.random() - 0.5) * 2, vy: 2 + Math.random() * 3,
      w: 7 + Math.random() * 8, h: 4 + Math.random() * 6, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.3, tilt: Math.random() * 6, vt: 0.05 + Math.random() * 0.15,
      color: COLORS[(Math.random() * COLORS.length) | 0], circle: Math.random() < 0.25, life: 0 });
  }

  tick(now) {
    const dt = Math.min((now - this.last) / 16.67, 3); this.last = now;
    const ctx = this.ctx, d = this.dpr;
    ctx.clearRect(0, 0, this.c.width, this.c.height);
    this.parts = this.parts.filter(p => p.y < innerHeight + 40 && p.life < 600);
    for (const p of this.parts) {
      p.life += dt;
      p.vy += 0.25 * dt; p.vx *= Math.pow(0.985, dt); p.vy = Math.min(p.vy, 4.5);
      p.x += (p.vx + Math.sin(p.life * 0.05 + p.tilt) * 0.8) * dt; p.y += p.vy * dt;
      p.rot += p.vr * dt; p.tilt += p.vt * dt;
      ctx.save(); ctx.translate(p.x * d, p.y * d); ctx.rotate(p.rot); ctx.scale(1, Math.cos(p.tilt));
      ctx.fillStyle = p.color;
      if (p.circle) { ctx.beginPath(); ctx.arc(0, 0, p.h * 0.6 * d, 0, Math.PI * 2); ctx.fill(); }
      else ctx.fillRect(-p.w / 2 * d, -p.h / 2 * d, p.w * d, p.h * d);
      ctx.restore();
    }
    if (this.parts.length) requestAnimationFrame(t => this.tick(t));
    else { this.running = false; ctx.clearRect(0, 0, this.c.width, this.c.height); }
  }
}
