// Live 60 FPS 10-Piston Steam Engine visualizer for RAM, GPU VRAM, and Memory Limit.
// Each engine has 10 cutaway cylinders (10% resolution each):
// - Active pistons pump in a staggered crankshaft wave; idle pistons rest parked
// - Flywheel + crankshaft RPM and brass exhaust steam puffs accelerate with usage/load
// - Cylinder glow and steam tint shift from cool cyan -> warm amber -> red-hot
import { useEffect, useMemo, useRef, useState } from "react";
import { formatBytes } from "./format";
import { LEVEL_COLORS, type MemorySample, meterTooltip } from "./memory";
import { buildEngines, type EngineSpec, PISTONS_PER_ENGINE, pistonPhase, pistonStroke, type SteamPuff, stepSteamPuffs } from "./engine";
import { Tip } from "./Tip";

interface EngineSim {
  theta: number;
  puffs: SteamPuff[];
  prevTop: boolean[];
}

export function MemoryEngineView({ sample }: { sample: MemorySample }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { engines, spillingModels } = useMemo(() => buildEngines(sample), [sample]);
  const [width, setWidth] = useState(0);
  const rowH = 114;
  const height = engines.length * rowH + 16;

  const simsRef = useRef<Record<string, EngineSim>>({});
  const enginesRef = useRef<EngineSpec[]>(engines);
  enginesRef.current = engines;

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(420, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const c = canvasRef.current;
    if (!c || !width) return;
    let raf = 0;
    let last = performance.now();

    const draw = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      const list = enginesRef.current;
      const H = list.length * rowH + 16;
      const dpr = window.devicePixelRatio || 1;
      if (c.width !== Math.round(width * dpr) || c.height !== Math.round(H * dpr)) {
        c.width = Math.round(width * dpr);
        c.height = Math.round(H * dpr);
      }
      const ctx = c.getContext("2d")!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Engine-room backdrop.
      const bg = ctx.createLinearGradient(0, 0, 0, H);
      bg.addColorStop(0, "#09101E");
      bg.addColorStop(1, "#111B33");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, width, H);

      list.forEach((eng, row) => {
        const sim = (simsRef.current[eng.key] ??= {
          theta: row * 1.1,
          puffs: [],
          prevTop: Array(PISTONS_PER_ENGINE).fill(false),
        });
        sim.theta = (sim.theta + eng.rpmRadPerSec * dt) % (Math.PI * 2);
        sim.puffs = stepSteamPuffs(sim.puffs, dt);

        const y0 = 8 + row * rowH;
        const padX = 14;
        const bayW = width - padX * 2;
        const bayH = rowH - 10;

        // Engine bay frame.
        ctx.fillStyle = "#131F38";
        ctx.strokeStyle = eng.level === "danger" ? "#EF4444" : eng.level === "warn" ? "#F59E0B" : "#2A3A5E";
        ctx.lineWidth = eng.level === "ok" ? 1.5 : 2;
        ctx.beginPath();
        ctx.roundRect(padX, y0, bayW, bayH, 10);
        ctx.fill();
        ctx.stroke();

        // Left: spinning brass flywheel.
        const wheelR = 26;
        const wheelX = padX + 42;
        const wheelY = y0 + bayH * 0.56;
        ctx.save();
        ctx.translate(wheelX, wheelY);
        ctx.rotate(sim.theta);
        ctx.strokeStyle = eng.activePistons > 0 ? "#FACC15" : "#475569";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.arc(0, 0, wheelR, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = eng.activePistons > 0 ? "#CA8A04" : "#334155";
        ctx.lineWidth = 2;
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * Math.PI * 2;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(Math.cos(a) * (wheelR - 2), Math.sin(a) * (wheelR - 2));
          ctx.stroke();
        }
        ctx.fillStyle = eng.activePistons > 0 ? eng.accentColor : "#64748B";
        ctx.beginPath();
        ctx.arc(0, 0, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();

        // Flywheel RPM tag.
        ctx.textAlign = "center";
        ctx.fillStyle = "#94A3B8";
        ctx.font = '700 9px "Bahnschrift", "Segoe UI", sans-serif';
        ctx.fillText(eng.activePistons > 0 ? `${Math.round(eng.rpmRadPerSec * 28)} RPM` : "IDLE", wheelX, y0 + 18);

        // Right readout box width.
        const rightW = Math.min(190, Math.max(150, bayW * 0.25));
        const rightX = padX + bayW - rightW;

        // Center: 10 cutaway cylinders + crankshaft.
        const cylAreaLeft = padX + 86;
        const cylAreaRight = rightX - 14;
        const cylAreaW = Math.max(200, cylAreaRight - cylAreaLeft);
        const slotW = cylAreaW / PISTONS_PER_ENGINE;
        const cylW = Math.min(34, Math.max(16, slotW - 6));
        const cylTop = y0 + 24;
        const cylH = 42;
        const crankY = y0 + bayH - 20;

        // Horizontal steel crankshaft bar running under all 10 cylinders.
        ctx.strokeStyle = "#475569";
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(wheelX + wheelR - 4, crankY);
        ctx.lineTo(cylAreaRight - 4, crankY);
        ctx.stroke();

        // 90% redline marker across cylinders 9 and 10.
        const redX = cylAreaLeft + 8 * slotW;
        ctx.strokeStyle = "rgba(239, 68, 68, .45)";
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(redX - 1, cylTop - 4);
        ctx.lineTo(redX - 1, crankY + 4);
        ctx.stroke();
        ctx.setLineDash([]);

        // Draw rising steam puffs behind/above cylinder chimneys.
        for (const p of sim.puffs) {
          ctx.save();
          ctx.globalAlpha = Math.max(0, p.alpha);
          ctx.fillStyle = p.color;
          ctx.beginPath();
          ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }

        // Draw all 10 cylinders & pistons.
        for (let i = 0; i < PISTONS_PER_ENGINE; i++) {
          const cx = cylAreaLeft + i * slotW + slotW / 2;
          const x = cx - cylW / 2;
          const active = i < eng.activePistons;
          const stroke = pistonStroke(i, eng.activePistons, sim.theta);
          const angle = sim.theta + pistonPhase(i);

          // Emit steam puff whenever an active piston crests top dead center.
          const isNearTop = active && stroke < 0.16;
          if (isNearTop && !sim.prevTop[i]) {
            const count = eng.heat > 0.7 ? 2 : 1;
            for (let k = 0; k < count; k++) {
              sim.puffs.push({
                x: cx + (Math.random() - 0.5) * 4,
                y: cylTop - 5,
                vx: (Math.random() - 0.5) * (16 + eng.heat * 28),
                vy: -(24 + eng.heat * 48 + Math.random() * 14),
                r: 2.5 + eng.heat * 2.5,
                alpha: 0.45 + eng.heat * 0.35,
                maxAlpha: 0.8,
                color: eng.heat > 0.75 ? "#FCA5A5" : eng.heat > 0.45 ? "#FDE68A" : "#E2E8F0",
              });
            }
          }
          sim.prevTop[i] = isNearTop;

          // Brass exhaust nozzle above cylinder.
          ctx.fillStyle = active ? "#CA8A04" : "#334155";
          ctx.fillRect(cx - 3, cylTop - 6, 6, 6);

          // Cylinder cavity background.
          ctx.fillStyle = "#0A101D";
          ctx.strokeStyle = active ? (i >= 8 ? "#EF4444" : eng.accentColor) : "#263554";
          ctx.lineWidth = active ? 1.6 : 1;
          ctx.beginPath();
          ctx.roundRect(x, cylTop, cylW, cylH, 3);
          ctx.fill();
          ctx.stroke();

          const pistonH = 12;
          const travel = cylH - pistonH - 4;
          const pistonY = cylTop + 2 + stroke * travel;

          // Glowing compressed steam chamber above the active piston head.
          if (active) {
            const chamberH = Math.max(2, pistonY - cylTop - 1);
            const intensity = 0.25 + (1 - stroke) * 0.55;
            ctx.save();
            ctx.globalAlpha = intensity;
            ctx.fillStyle = i >= 8 && eng.level !== "ok" ? "#EF4444" : eng.accentColor;
            ctx.fillRect(x + 1.5, cylTop + 1.5, cylW - 3, chamberH);
            ctx.restore();
          }

          // Connecting rod linking piston pin to crank throw.
          const crankOffX = active ? Math.sin(angle) * 4.5 : 0;
          const crankOffY = active ? Math.cos(angle) * 4.5 : 3;
          ctx.strokeStyle = active ? "#CBD5E1" : "#475569";
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.moveTo(cx, pistonY + pistonH - 2);
          ctx.lineTo(cx + crankOffX, crankY + crankOffY);
          ctx.stroke();

          // Crank throw pin.
          ctx.fillStyle = active ? "#FACC15" : "#475569";
          ctx.beginPath();
          ctx.arc(cx + crankOffX, crankY + crankOffY, 2.8, 0, Math.PI * 2);
          ctx.fill();

          // Machined steel piston head + dual compression rings.
          const headGrad = ctx.createLinearGradient(x, 0, x + cylW, 0);
          if (active) {
            headGrad.addColorStop(0, "#94A3B8");
            headGrad.addColorStop(0.5, "#F1F5F9");
            headGrad.addColorStop(1, "#64748B");
          } else {
            headGrad.addColorStop(0, "#334155");
            headGrad.addColorStop(0.5, "#475569");
            headGrad.addColorStop(1, "#1E293B");
          }
          ctx.fillStyle = headGrad;
          ctx.fillRect(x + 2, pistonY, cylW - 4, pistonH);
          ctx.strokeStyle = "#0F172A";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x + 2, pistonY + 3.5);
          ctx.lineTo(x + cylW - 2, pistonY + 3.5);
          ctx.moveTo(x + 2, pistonY + 7);
          ctx.lineTo(x + cylW - 2, pistonY + 7);
          ctx.stroke();

          // Cylinder index number (1..10) cleanly below crankshaft.
          ctx.fillStyle = active ? "#E2E8F0" : "#475569";
          ctx.font = '600 8px "Bahnschrift", "Segoe UI", sans-serif';
          ctx.textAlign = "center";
          ctx.fillText(String(i + 1), cx, y0 + bayH - 4);
        }

        // Right nameplate readout.
        ctx.textAlign = "left";
        ctx.fillStyle = "#94A3B8";
        ctx.font = '800 10px "Bahnschrift", "Segoe UI", sans-serif';
        ctx.fillText(eng.label, rightX, y0 + 20);

        const pctText = `${eng.pct}%`;
        ctx.fillStyle = LEVEL_COLORS[eng.level];
        ctx.font = '800 26px "Bahnschrift", "Segoe UI", sans-serif';
        ctx.fillText(pctText, rightX, y0 + 48);
        const pctW = ctx.measureText(pctText).width;

        ctx.fillStyle = "#FACC15";
        ctx.font = '700 11px "Bahnschrift", "Segoe UI", sans-serif';
        ctx.fillText(`${eng.activePistons}/10 pistons`, rightX + pctW + 8, y0 + 45);

        ctx.fillStyle = "#E2E8F0";
        ctx.font = '600 11px "Segoe UI", sans-serif';
        ctx.fillText(`${formatBytes(eng.used)} of ${formatBytes(eng.limit)}`, rightX, y0 + 66);

        const sub = [
          eng.temp != null ? `${Math.round(eng.temp)} °C` : null,
          eng.load != null ? `${Math.round(eng.load)}% compute` : null,
          eng.topSummary ? `Top: ${eng.topSummary}` : eng.subtitle,
        ].filter(Boolean).join(" · ");
        ctx.fillStyle = "#94A3B8";
        ctx.font = '400 10px "Segoe UI", sans-serif';
        const clipped = sub.length > 26 ? `${sub.slice(0, 25)}…` : sub;
        ctx.fillText(clipped, rightX, y0 + 82);
      });

      raf = requestAnimationFrame(draw);
    };

    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [width, engines.length]);

  return (
    <section className="panel-card tanks-card">
      <div className="card-head">
        <h3>
          ⚙ 10-Piston Steam Engine Room
          <Tip text="Each engine has 10 pistons (10% each): at 70%, 7 of 10 pistons actively pump while 3 rest idle. Higher usage or GPU load spins the flywheel faster, pumps more steam out of the brass exhaust stacks, and glows hotter toward redline (cylinders 9–10)." />
        </h3>
        <div className="tanks-legend muted small">
          <span><i className="dot" style={{ background: "#22D3EE" }} />Cool</span>
          <span><i className="dot" style={{ background: "#F59E0B" }} />Warm</span>
          <span><i className="dot" style={{ background: "#EF4444" }} />Redline (9–10)</span>
        </div>
      </div>

      {spillingModels.length > 0 && (
        <div className="engine-spill">
          ⚠ Steam overflow: <b>{spillingModels.join(", ")}</b> exceeds GPU VRAM and is spilling into slower RAM.
        </div>
      )}

      <div className="tanks-canvas-host" ref={hostRef} title={engines.map(e => meterTooltip(e.key, sample)).join("\n\n")}>
        <canvas ref={canvasRef} style={{ width, height }} />
      </div>
    </section>
  );
}
