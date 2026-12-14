// Live 60 FPS Phase-Transition Boiler Tanks for Memory & GPU:
// Liquid water at the bottom = FREE headroom; evaporated vapor particles above = USED memory.
// As usage or GPU temperature rises, more water evaporates, particles bounce faster,
// and the vapor + base heating coils shift from cool cyan -> amber -> red-hot.
import { useEffect, useMemo, useRef, useState } from "react";
import { formatBytes } from "./format";
import { LEVEL_COLORS, type MemorySample, meterTooltip } from "./memory";
import { type Bubble, buildTanks, stepVaporParticles, type TankSpec, type VaporParticle } from "./tanks";
import { Tip } from "./Tip";

interface TankSim {
  particles: VaporParticle[];
  bubbles: Bubble[];
}

function syncParticles(sim: TankSim, spec: TankSpec, left: number, right: number, topY: number, liquidY: number) {
  const w = Math.max(20, right - left);
  const h = Math.max(12, liquidY - topY - 4);
  while (sim.particles.length < spec.particleCount) {
    const angle = Math.random() * Math.PI * 2;
    const speed = spec.targetSpeed * (0.7 + Math.random() * 0.6);
    const app = spec.apps.length ? spec.apps[sim.particles.length % spec.apps.length] : null;
    sim.particles.push({
      x: left + 6 + Math.random() * Math.max(4, w - 12),
      y: topY + 6 + Math.random() * Math.max(4, h - 12),
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      r: 2.3 + Math.random() * 2.1,
      app: app?.name ?? spec.label,
      color: spec.vaporColor,
    });
  }
  if (sim.particles.length > spec.particleCount) {
    sim.particles.length = spec.particleCount;
  }
  for (const p of sim.particles) {
    p.color = spec.vaporColor;
  }
}

export function MemoryTanksView({ sample }: { sample: MemorySample }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ w: 0, h: 280 });
  const simsRef = useRef<Record<string, TankSim>>({});
  const { tanks, spillingModels } = useMemo(() => buildTanks(sample), [sample]);
  const tanksRef = useRef(tanks);
  const spillRef = useRef(spillingModels.length > 0);
  tanksRef.current = tanks;
  spillRef.current = spillingModels.length > 0;

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: Math.max(320, Math.round(e.contentRect.width)), h: 270 }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !size.w) return;
    let raf = 0;
    let last = performance.now();

    const draw = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      const tSec = now / 1000;
      const dpr = window.devicePixelRatio || 1;
      const W = size.w;
      const H = size.h;
      if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
        c.width = Math.round(W * dpr);
        c.height = Math.round(H * dpr);
      }
      const ctx = c.getContext("2d")!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Dark chamber backdrop.
      const bg = ctx.createLinearGradient(0, 0, 0, H);
      bg.addColorStop(0, "#09101E");
      bg.addColorStop(1, "#121D35");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);

      const list = tanksRef.current;
      const n = list.length || 1;
      const padX = 24;
      const gap = Math.min(36, Math.max(18, W * 0.04));
      const tankW = Math.min(180, Math.max(90, (W - padX * 2 - gap * (n - 1)) / n));
      const totalW = tankW * n + gap * (n - 1);
      const startX = (W - totalW) / 2;
      const topY = 26;
      const botY = H - 30;
      const tankH = botY - topY;

      // Overflow conduit pipe between GPU VRAM (index 1) and RAM (index 0) when present.
      if (list.length >= 2 && list[0].key === "ram" && list[1].key === "gpu") {
        const xRam = startX + tankW / 2;
        const xGpu = startX + tankW + gap + tankW / 2;
        const pipeY = 11;
        const spilling = spillRef.current;
        ctx.save();
        ctx.strokeStyle = spilling ? "#F59E0B" : "#263554";
        ctx.lineWidth = spilling ? 5 : 3;
        ctx.beginPath();
        ctx.moveTo(xGpu, topY);
        ctx.lineTo(xGpu, pipeY);
        ctx.lineTo(xRam, pipeY);
        ctx.lineTo(xRam, topY);
        ctx.stroke();

        if (spilling) {
          // Animated glowing vapor pulses traveling from GPU -> RAM.
          for (let i = 0; i < 6; i++) {
            const prog = (tSec * 0.7 + i / 6) % 1;
            const px = xGpu - prog * (xGpu - xRam);
            ctx.fillStyle = "#FACC15";
            ctx.beginPath();
            ctx.arc(px, pipeY, 3, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.fillStyle = "#FCD34D";
          ctx.font = '700 10px "Bahnschrift", "Segoe UI", sans-serif';
          ctx.textAlign = "center";
          ctx.fillText("VRAM → RAM SPILL", (xRam + xGpu) / 2, pipeY - 3);
        }
        ctx.restore();
      }

      list.forEach((spec, i) => {
        const x = startX + i * (tankW + gap);
        const right = x + tankW;
        const liquidH = Math.max(0, tankH * spec.liquidShare);
        const liquidY = botY - liquidH;

        const sim = (simsRef.current[spec.key] ??= { particles: [], bubbles: [] });
        syncParticles(sim, spec, x + 5, right - 5, topY + 5, liquidY);
        stepVaporParticles(sim.particles, dt, x + 5, right - 5, topY + 5, liquidY, spec.targetSpeed);

        // Update boiling bubbles inside the remaining liquid pool.
        const maxBubbles = liquidH > 12 ? Math.round(3 + spec.boilRate * 18) : 0;
        if (sim.bubbles.length < maxBubbles && Math.random() < 0.25 + spec.boilRate * 0.5) {
          sim.bubbles.push({
            x: x + 10 + Math.random() * (tankW - 20),
            y: botY - 4,
            r: 1.5 + Math.random() * (1.5 + spec.heat * 2),
            vy: 24 + spec.heat * 95 + Math.random() * 25,
          });
        }
        sim.bubbles = sim.bubbles.filter(b => {
          b.y -= b.vy * dt;
          b.x += Math.sin(tSec * 6 + b.y * 0.08) * 14 * dt;
          return b.y > liquidY + 2;
        });

        // Thermal ambient glow inside the evaporated upper chamber.
        ctx.save();
        const rad = 12;
        ctx.beginPath();
        ctx.roundRect(x, topY, tankW, tankH, rad);
        ctx.clip();

        const vaporBg = ctx.createLinearGradient(x, topY, x, botY);
        vaporBg.addColorStop(0, spec.heat > 0.7 ? "rgba(239, 68, 68, .22)" : spec.heat > 0.45 ? "rgba(245, 158, 11, .16)" : "rgba(34, 211, 238, .08)");
        vaporBg.addColorStop(1, "rgba(11, 18, 32, .85)");
        ctx.fillStyle = vaporBg;
        ctx.fillRect(x, topY, tankW, tankH);

        // Animated liquid water pool at the bottom (= FREE space).
        if (liquidH > 1) {
          const waveAmp = 1.6 + spec.boilRate * 4.5;
          const waveFreq = 0.055;
          const waveSpeed = 2.4 + spec.heat * 7;
          ctx.beginPath();
          ctx.moveTo(x, botY);
          ctx.lineTo(x, liquidY);
          for (let wx = 0; wx <= tankW; wx += 6) {
            const wy = liquidY + Math.sin(wx * waveFreq + tSec * waveSpeed + i) * waveAmp;
            ctx.lineTo(x + wx, wy);
          }
          ctx.lineTo(right, botY);
          ctx.closePath();
          const liqGrad = ctx.createLinearGradient(x, liquidY, x, botY);
          liqGrad.addColorStop(0, `${spec.liquidColor}CC`);
          liqGrad.addColorStop(1, `${spec.liquidColor}55`);
          ctx.fillStyle = liqGrad;
          ctx.fill();

          // Bright meniscus surface highlight.
          ctx.strokeStyle = "rgba(224, 242, 254, .65)";
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          for (let wx = 0; wx <= tankW; wx += 6) {
            const wy = liquidY + Math.sin(wx * waveFreq + tSec * waveSpeed + i) * waveAmp;
            if (wx === 0) ctx.moveTo(x + wx, wy);
            else ctx.lineTo(x + wx, wy);
          }
          ctx.stroke();

          // Rising bubbles inside liquid.
          ctx.strokeStyle = "rgba(255, 255, 255, .55)";
          ctx.lineWidth = 1;
          for (const b of sim.bubbles) {
            ctx.beginPath();
            ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
            ctx.stroke();
          }
        }

        // Evaporated vapor particles bouncing rapidly above the liquid.
        for (const p of sim.particles) {
          // Soft motion tail.
          ctx.strokeStyle = `${p.color}55`;
          ctx.lineWidth = p.r * 0.9;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(p.x - p.vx * 0.035, p.y - p.vy * 0.035);
          ctx.stroke();

          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fill();
        }

        // 90% critical evaporation line (10% from bottom = 90% evaporated!).
        const y90 = botY - tankH * 0.1;
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = "rgba(239, 68, 68, .7)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x + 4, y90);
        ctx.lineTo(right - 4, y90);
        ctx.stroke();
        ctx.setLineDash([]);

        // Glass specular reflection strip on the left side.
        const glass = ctx.createLinearGradient(x, 0, x + 22, 0);
        glass.addColorStop(0, "rgba(255, 255, 255, .14)");
        glass.addColorStop(1, "rgba(255, 255, 255, 0)");
        ctx.fillStyle = glass;
        ctx.fillRect(x + 4, topY + 6, 18, tankH - 12);

        // Graduation ticks along right glass edge (25%, 50%, 75% evaporated).
        ctx.strokeStyle = "rgba(148, 163, 184, .35)";
        ctx.lineWidth = 1;
        for (const mark of [0.25, 0.5, 0.75]) {
          const my = topY + tankH * mark;
          ctx.beginPath();
          ctx.moveTo(right - 9, my);
          ctx.lineTo(right - 2, my);
          ctx.stroke();
        }

        ctx.restore();

        // Outer glass tank rim (glows red on danger, amber on warn).
        ctx.strokeStyle = spec.level === "danger" ? "#EF4444" : spec.level === "warn" ? "#F59E0B" : "#3B5080";
        ctx.lineWidth = spec.level === "ok" ? 2 : 2.5;
        ctx.beginPath();
        ctx.roundRect(x, topY, tankW, tankH, rad);
        ctx.stroke();

        // Metallic top cap.
        ctx.fillStyle = "#1E2B48";
        ctx.strokeStyle = "#3B5080";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.roundRect(x + tankW * 0.25, topY - 7, tankW * 0.5, 9, 4);
        ctx.fill();
        ctx.stroke();

        // Heating element / burner coils underneath the tank (glow hotter as heat -> 1).
        const coilY = botY + 8;
        ctx.save();
        if (spec.heat > 0.35) {
          ctx.shadowColor = spec.coilColor;
          ctx.shadowBlur = 4 + spec.heat * 14;
        }
        ctx.strokeStyle = spec.coilColor;
        ctx.lineWidth = 3.5;
        ctx.lineCap = "round";
        ctx.beginPath();
        const coils = 5;
        const cLeft = x + 18;
        const cRight = right - 18;
        const step = (cRight - cLeft) / coils;
        for (let k = 0; k < coils; k++) {
          const sx = cLeft + k * step;
          ctx.moveTo(sx + 2, coilY);
          ctx.lineTo(sx + step - 4, coilY);
        }
        ctx.stroke();
        ctx.restore();

        // Center-glass percentage badge so it reads instantaneously.
        ctx.textAlign = "center";
        ctx.fillStyle = LEVEL_COLORS[spec.level];
        ctx.font = '800 28px "Bahnschrift", "Segoe UI", sans-serif';
        ctx.fillText(`${spec.pct}%`, x + tankW / 2, topY + tankH * 0.44);
        ctx.fillStyle = "rgba(226, 232, 240, .82)";
        ctx.font = '600 11px "Segoe UI", sans-serif';
        ctx.fillText(`${formatBytes(spec.used)} / ${formatBytes(spec.limit)}`, x + tankW / 2, topY + tankH * 0.44 + 17);
        ctx.fillStyle = "rgba(148, 163, 184, .85)";
        ctx.font = '600 10px "Segoe UI", sans-serif';
        ctx.fillText(
          spec.pct >= 90 ? "BOILING · CRITICAL" : spec.pct >= 70 ? `${spec.pct}% evaporated · hot` : `${100 - spec.pct}% cool liquid free`,
          x + tankW / 2,
          topY + tankH * 0.44 + 32
        );
      });

      raf = requestAnimationFrame(draw);
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [size.w, size.h]);

  return (
    <section className="panel-card tanks-card">
      <div className="card-head">
        <h3>
          🧪 Live Phase-Transition Tanks
          <Tip text="Cool liquid water at the bottom represents FREE memory headroom. As RAM or VRAM fills up, that share of water boils and evaporates into fast-moving vapor particles above — moving faster and glowing hotter red as load or temperature climbs." />
        </h3>
        <div className="tanks-legend muted small">
          <span><i className="dot" style={{ background: "#0EA5E9" }} />Cool liquid = free</span>
          <span><i className="dot" style={{ background: "#F59E0B" }} />Fast vapor = used</span>
          <span><i className="dot" style={{ background: "#EF4444" }} />Red-hot = 85–90%+</span>
        </div>
      </div>

      <div className="tanks-canvas-host" ref={hostRef}>
        <canvas ref={canvasRef} style={{ width: size.w, height: size.h }} />
      </div>

      <div className="tanks-meta" style={{ gridTemplateColumns: `repeat(${tanks.length}, minmax(0, 1fr))` }}>
        {tanks.map(t => (
          <div key={t.key} className={`tank-caption ${t.level}`} title={meterTooltip(t.key, sample)}>
            <div className="row">
              <b>{t.label}</b>
              <span className="muted small">{t.subtitle}</span>
            </div>
            <div className="small muted">
              {t.temp != null ? `${Math.round(t.temp)} °C · ` : ""}
              {t.load != null ? `${Math.round(t.load)}% compute · ` : ""}
              {t.apps.length ? `Top: ${t.apps.slice(0, 2).map(a => `${a.name} (${formatBytes(a.bytes)})`).join(", ")}` : `${formatBytes(t.used)} in use`}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
