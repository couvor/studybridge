"use client";

import { useRef, useState } from "react";

// 柱状 + 平滑曲线双轴组合图（对齐 8080 后台图表样式）：
// 柱子走右轴、曲线走左轴，曲线带面积渐变填充与空心数据点，顶部居中图例。
// 鼠标悬停显示十字参考线 + 数值浮窗；平滑曲线做单调钳制，不会冲到 0 以下。
interface Series {
  name: string;
  unit: string;
  values: number[];
}

interface Props {
  title: string;
  labels: string[];
  line: Series;
  /** 可选第二条曲线（与 line 共用左轴） */
  line2?: Series;
  bars: Series;
}

export const CHART_COLORS = {
  line: "#0d9488",
  line2: "#d97706",
  bar: "rgba(127, 200, 216, 0.85)",
  barSolid: "#7fc8d8",
  gray: "#94a3b8",
};

/** 把最大值向上取整到 1/2/2.5/5/10 的整档，让刻度好看 */
function niceMax(v: number): number {
  if (v <= 0) return 5;
  const pow = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) {
    if (v <= m * pow) return m * pow;
  }
  return 10 * pow;
}

function fmtTick(v: number): string {
  if (v >= 10000) return `${(v / 10000).toFixed(v % 10000 === 0 ? 0 : 1)}万`;
  return v.toLocaleString("zh-CN", { maximumFractionDigits: 1 });
}

/**
 * Catmull-Rom 转贝塞尔平滑曲线，控制点 y 钳制在相邻数据点之间，
 * 避免曲线在 0 附近下冲成负数或冲过峰值。
 */
function smoothPath(pts: { x: number; y: number }[]): string {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M ${pts[0].x} ${pts[0].y}`;
  let d = `M ${pts[0].x} ${pts[0].y}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const lo = Math.min(p1.y, p2.y);
    const hi = Math.max(p1.y, p2.y);
    const clampY = (y: number) => Math.min(hi, Math.max(lo, y));
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = clampY(p1.y + (p2.y - p0.y) / 6);
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = clampY(p2.y - (p3.y - p1.y) / 6);
    d += ` C ${c1x} ${c1y}, ${c2x} ${c2y}, ${p2.x} ${p2.y}`;
  }
  return d;
}

export default function ComboChart({ title, labels, line, line2, bars }: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<number | null>(null);

  const W = 880;
  const H = 380;
  const padL = 64;
  const padR = 64;
  const padT = 58;
  const padB = 38;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const n = labels.length;
  const baseY = padT + innerH;

  if (n === 0) {
    return (
      <div>
        <h3 className="font-bold text-[17px]">{title}</h3>
        <div className="text-center text-dim text-[13px] py-14">暂无数据</div>
      </div>
    );
  }

  const leftMax = niceMax(Math.max(...line.values, ...(line2?.values ?? [])));
  const rightMax = niceMax(Math.max(...bars.values));
  const slot = innerW / n;
  const x = (i: number) => padL + slot * (i + 0.5);
  const yL = (v: number) => padT + innerH * (1 - v / leftMax);
  const yR = (v: number) => padT + innerH * (1 - v / rightMax);
  const barW = Math.min(38, slot * 0.44);
  const ticks = [0, 0.2, 0.4, 0.6, 0.8, 1];
  const linePts = line.values.map((v, i) => ({ x: x(i), y: yL(v) }));
  const linePath = smoothPath(linePts);
  const areaPath = `${linePath} L ${x(n - 1)} ${baseY} L ${x(0)} ${baseY} Z`;
  const gid = `combo-${title.length}-${n}-${leftMax}`;

  function onMove(e: React.MouseEvent) {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const i = Math.floor((px - padL) / slot);
    setHover(i >= 0 && i < n ? i : null);
  }

  const tipRows =
    hover === null
      ? []
      : [
          { color: CHART_COLORS.line, name: line.name, value: line.values[hover] },
          ...(line2
            ? [{ color: CHART_COLORS.line2, name: line2.name, value: line2.values[hover] }]
            : []),
          { color: CHART_COLORS.barSolid, name: bars.name, value: bars.values[hover] },
        ];
  const tipW = 168;
  const tipH = 34 + tipRows.length * 22;
  const tipX =
    hover === null ? 0 : Math.min(Math.max(x(hover) - tipW / 2, padL), W - padR - tipW);

  return (
    <div>
      <h3 className="font-bold text-[17px] mb-1">{title}</h3>
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="w-full h-auto cursor-crosshair"
        role="img"
        aria-label={title}
        onMouseMove={onMove}
        onMouseLeave={() => setHover(null)}
        onClick={onMove}
      >
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={CHART_COLORS.line} stopOpacity="0.16" />
            <stop offset="1" stopColor={CHART_COLORS.line} stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* 单位 + 图例 */}
        <text x={padL - 44} y={30} fontSize={13} fill="var(--dim)">{line.unit}</text>
        <text x={W - padR + 16} y={30} fontSize={13} fill="var(--dim)">{bars.unit}</text>
        <g fontSize={13.5} fill="var(--mute)">
          <line x1={W / 2 - (line2 ? 215 : 150)} y1={26} x2={W / 2 - (line2 ? 183 : 118)} y2={26} stroke={CHART_COLORS.line} strokeWidth={2.5} />
          <circle cx={W / 2 - (line2 ? 199 : 134)} cy={26} r={5} fill="var(--surface)" stroke={CHART_COLORS.line} strokeWidth={2.5} />
          <text x={W / 2 - (line2 ? 173 : 108)} y={31}>{line.name}</text>
          {line2 && (
            <>
              <line x1={W / 2 - 75} y1={26} x2={W / 2 - 43} y2={26} stroke={CHART_COLORS.line2} strokeWidth={2.5} />
              <circle cx={W / 2 - 59} cy={26} r={5} fill="var(--surface)" stroke={CHART_COLORS.line2} strokeWidth={2.5} />
              <text x={W / 2 - 33} y={31}>{line2.name}</text>
            </>
          )}
          <rect x={W / 2 + (line2 ? 62 : 28)} y={18} width={30} height={15} rx={4} fill={CHART_COLORS.bar} />
          <text x={W / 2 + (line2 ? 100 : 66)} y={31}>{bars.name}</text>
        </g>

        {/* 网格 + 双轴刻度 */}
        {ticks.map((t) => {
          const gy = padT + innerH * (1 - t);
          return (
            <g key={t}>
              <line x1={padL} y1={gy} x2={W - padR} y2={gy} stroke="var(--line)" strokeWidth={1} />
              <text x={padL - 12} y={gy + 4} textAnchor="end" fontSize={12.5} fill="var(--dim)">
                {fmtTick(leftMax * t)}
              </text>
              <text x={W - padR + 12} y={gy + 4} fontSize={12.5} fill="var(--dim)">
                {fmtTick(rightMax * t)}
              </text>
            </g>
          );
        })}

        {/* 悬停参考线 */}
        {hover !== null && (
          <line
            x1={x(hover)}
            y1={padT}
            x2={x(hover)}
            y2={baseY}
            stroke="var(--dim)"
            strokeWidth={1}
            strokeDasharray="4 4"
            opacity={0.6}
          />
        )}

        {/* 柱子 */}
        {bars.values.map((v, i) => {
          const h = Math.max(0, baseY - yR(v));
          return (
            <rect
              key={i}
              x={x(i) - barW / 2}
              y={baseY - h}
              width={barW}
              height={h}
              rx={7}
              fill={CHART_COLORS.bar}
              opacity={hover === null || hover === i ? 1 : 0.45}
            />
          );
        })}

        {/* 曲线面积 + 线 + 数据点 */}
        <path d={areaPath} fill={`url(#${gid})`} />
        <path d={linePath} fill="none" stroke={CHART_COLORS.line} strokeWidth={2.5} strokeLinecap="round" />
        {linePts.map((p, i) => (
          <circle
            key={i}
            cx={p.x}
            cy={p.y}
            r={hover === i ? 6.5 : 4.5}
            fill="var(--surface)"
            stroke={CHART_COLORS.line}
            strokeWidth={2.5}
          />
        ))}

        {line2 && (
          <>
            <path
              d={smoothPath(line2.values.map((v, i) => ({ x: x(i), y: yL(v) })))}
              fill="none"
              stroke={CHART_COLORS.line2}
              strokeWidth={2.5}
              strokeLinecap="round"
            />
            {line2.values.map((v, i) => (
              <circle
                key={i}
                cx={x(i)}
                cy={yL(v)}
                r={hover === i ? 6.5 : 4.5}
                fill="var(--surface)"
                stroke={CHART_COLORS.line2}
                strokeWidth={2.5}
              />
            ))}
          </>
        )}

        {/* 日期 */}
        {labels.map((lb, i) => (
          <text
            key={i}
            x={x(i)}
            y={H - 12}
            textAnchor="middle"
            fontSize={12.5}
            fontWeight={hover === i ? 700 : 400}
            fill={hover === i ? "var(--fg)" : "var(--dim)"}
          >
            {lb.slice(5)}
          </text>
        ))}

        {/* 悬停浮窗 */}
        {hover !== null && (
          <g pointerEvents="none">
            <rect
              x={tipX}
              y={padT + 6}
              width={tipW}
              height={tipH}
              rx={10}
              fill="var(--surface)"
              stroke="var(--line)"
              style={{ filter: "drop-shadow(0 10px 24px rgba(23,23,27,0.18))" }}
            />
            <text x={tipX + 14} y={padT + 28} fontSize={13} fontWeight={700} fill="var(--fg)">
              {labels[hover]}
            </text>
            {tipRows.map((r, i) => (
              <g key={r.name} fontSize={12.5}>
                <circle cx={tipX + 18} cy={padT + 48 + i * 22} r={4.5} fill={r.color} />
                <text x={tipX + 30} y={padT + 52 + i * 22} fill="var(--mute)">{r.name}</text>
                <text
                  x={tipX + tipW - 14}
                  y={padT + 52 + i * 22}
                  textAnchor="end"
                  fontWeight={700}
                  fill="var(--fg)"
                >
                  {r.value.toLocaleString("zh-CN")}
                </text>
              </g>
            ))}
          </g>
        )}
      </svg>
    </div>
  );
}
