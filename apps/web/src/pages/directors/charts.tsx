/**
 * Directors board charts (country-wise, 3D look), built with plain SVG — no extra chart library.
 *  - CountryBubbles: a packed-circle "bubble" chart, each country a shaded 3D sphere sized by value.
 *  - MonthlyBars3D: grouped isometric 3D columns, one group per month, one bar per country.
 */
import { useMemo } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { COLORS, compact, money, NoData } from '../../components/mis';

export interface GeoCountry {
  country: string;
  invoiced_rpt: number;
  pending_rpt: number;
  received_rpt: number;
  qty_mt: number;
  containers: number;
}
export interface GeoSeries {
  series: string[];
  hasOther: boolean;
  months: { ym: string; label: string; values: number[]; other: number; total: number }[];
}

/** Lighten (amt > 0) or darken (amt < 0) a hex colour, for the 3D faces and sphere shading. */
function shade(hex: string, amt: number): string {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  const f = (c: number) => Math.round(amt >= 0 ? c + (255 - c) * amt : c * (1 + amt));
  const to2 = (c: number) => Math.max(0, Math.min(255, c)).toString(16).padStart(2, '0');
  return `#${to2(f(r))}${to2(f(g))}${to2(f(b))}`;
}

const colorAt = (i: number) => COLORS[i % COLORS.length];

// ---------------------------------------------------------------- bubbles

interface Placed {
  x: number;
  y: number;
  r: number;
}

/** Greedy circle packing: place each circle (largest first) at the valid spot nearest the centre. */
function pack(radii: number[]): Placed[] {
  const gap = 3;
  const placed: Placed[] = [];
  for (const r of radii) {
    if (placed.length === 0) {
      placed.push({ x: 0, y: 0, r });
      continue;
    }
    let best: { x: number; y: number } | null = null;
    let bestD = Infinity;
    for (const p of placed) {
      const dist = p.r + r + gap;
      for (let a = 0; a < 360; a += 10) {
        const x = p.x + Math.cos((a * Math.PI) / 180) * dist;
        const y = p.y + Math.sin((a * Math.PI) / 180) * dist;
        let ok = true;
        for (const q of placed) {
          if (Math.hypot(x - q.x, y - q.y) < q.r + r + gap - 0.1) {
            ok = false;
            break;
          }
        }
        if (!ok) continue;
        const d = Math.hypot(x, y);
        if (d < bestD) {
          bestD = d;
          best = { x, y };
        }
      }
    }
    placed.push({ x: best?.x ?? 0, y: best?.y ?? 0, r });
  }
  return placed;
}

export function CountryBubbles({ countries, metric, ccy, onPick }: { countries: GeoCountry[]; metric: 'money' | 'goods'; ccy: 'USD' | 'INR'; onPick?: (country: string) => void }) {
  const W = 640;
  const H = 460;
  const laidOut = useMemo(() => {
    const value = (c: GeoCountry) => (metric === 'money' ? c.pending_rpt : c.qty_mt);
    const items = countries.filter((c) => value(c) > 0).sort((a, b) => value(b) - value(a)).slice(0, 18);
    if (!items.length) return null;
    const max = value(items[0]);
    // radius ∝ √value (area ∝ value); floor so small bubbles stay legible
    const radii = items.map((c) => Math.max(14, 90 * Math.sqrt(value(c) / max)));
    const placed = pack(radii);
    const minX = Math.min(...placed.map((p) => p.x - p.r));
    const maxX = Math.max(...placed.map((p) => p.x + p.r));
    const minY = Math.min(...placed.map((p) => p.y - p.r));
    const maxY = Math.max(...placed.map((p) => p.y + p.r));
    const pad = 8;
    const scale = Math.min((W - pad * 2) / (maxX - minX || 1), (H - pad * 2) / (maxY - minY || 1));
    const ox = pad - minX * scale + (W - pad * 2 - (maxX - minX) * scale) / 2;
    const oy = pad - minY * scale + (H - pad * 2 - (maxY - minY) * scale) / 2;
    return items.map((c, i) => ({ c, i, x: placed[i].x * scale + ox, y: placed[i].y * scale + oy, r: placed[i].r * scale, v: value(c) }));
  }, [countries, metric]);

  if (!laidOut) return <NoData label="No country data yet" />;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="Country bubble chart">
      <defs>
        {COLORS.map((c, i) => (
          <radialGradient key={i} id={`dir-sph-${i}`} cx="34%" cy="28%" r="78%">
            <stop offset="0%" stopColor={shade(c, 0.5)} />
            <stop offset="55%" stopColor={c} />
            <stop offset="100%" stopColor={shade(c, -0.38)} />
          </radialGradient>
        ))}
      </defs>
      {laidOut.map(({ c, i, x, y, r, v }) => {
        const label = metric === 'money' ? money(v, ccy) : `${compact(v)} MT`;
        const big = r > 30;
        const mid = r > 20;
        return (
          <g key={c.country} onClick={onPick ? () => onPick(c.country) : undefined} style={onPick ? { cursor: 'pointer' } : undefined}>
            <circle cx={x} cy={y + 1.5} r={r} fill="#000" opacity={0.14} />
            <circle cx={x} cy={y} r={r} fill={`url(#dir-sph-${i % COLORS.length})`} stroke={shade(colorAt(i), -0.3)} strokeWidth={0.5} />
            <title>{`${c.country} · ${money(c.pending_rpt, ccy)} due · ${compact(c.qty_mt)} MT to ship`}</title>
            {mid && (
              <text x={x} y={big ? y - 2 : y + 3} textAnchor="middle" fontSize={Math.max(8, Math.min(13, r / 3.4))} fontWeight={700} fill="#fff" style={{ pointerEvents: 'none' }}>
                {c.country.length > 14 && r < 48 ? `${c.country.slice(0, 12)}…` : c.country}
              </text>
            )}
            {big && (
              <text x={x} y={y + 13} textAnchor="middle" fontSize={Math.max(7.5, Math.min(11, r / 4.5))} fill="#f8fafc" style={{ pointerEvents: 'none' }}>
                {label}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

// ---------------------------------------------------------------- 3D bars

export function MonthlyBars3D({ data, unit, ccy, onPick }: { data: GeoSeries; unit: 'money' | 'mt'; ccy: 'USD' | 'INR'; onPick?: (country: string) => void }) {
  const series = useMemo(() => [...data.series, ...(data.hasOther ? ['Other'] : [])], [data]);
  const rows = data.months;
  const max = Math.max(1, ...rows.flatMap((m) => [...m.values, data.hasOther ? m.other : 0]));
  const fmt = (v: number) => (unit === 'money' ? money(v, ccy) : `${compact(v)} MT`);
  const tick = (v: number) => (unit === 'money' ? compact(v) : compact(v));

  if (!rows.some((m) => m.total > 0)) return <NoData label="Nothing scheduled in the next 6 months" />;

  // Geometry
  const W = 660;
  const H = 320;
  const padL = 46;
  const padR = 14;
  const padT = 14;
  const baseY = H - 46;
  const depth = 7;
  const plotW = W - padL - padR - depth;
  const groupW = plotW / rows.length;
  const barGap = 3;
  const bw = Math.max(5, (groupW - 16) / series.length - barGap);
  const yOf = (v: number) => baseY - (v / max) * (baseY - padT);

  const ticks = Array.from({ length: 5 }, (_, i) => (max * i) / 4);

  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="Monthly 3D bar chart">
        {/* gridlines + y ticks (with a slight 3D skew) */}
        {ticks.map((t, i) => {
          const y = yOf(t);
          return (
            <g key={i}>
              <line x1={padL} y1={y} x2={padL + plotW} y2={y} stroke="#e2e8f0" strokeWidth={0.8} />
              <line x1={padL + plotW} y1={y} x2={padL + plotW + depth} y2={y - depth} stroke="#eef2f7" strokeWidth={0.8} />
              <text x={padL - 6} y={y + 3} textAnchor="end" fontSize={8} fill="#64748b">
                {tick(t)}
              </text>
            </g>
          );
        })}
        {rows.map((m, gi) => {
          const gx = padL + gi * groupW + 8;
          const vals = [...m.values, ...(data.hasOther ? [m.other] : [])];
          return (
            <g key={m.ym}>
              {vals.map((v, si) => {
                const x = gx + si * (bw + barGap);
                const h = Math.max(0, baseY - yOf(v));
                if (h <= 0) return null;
                const top = baseY - h;
                const c = colorAt(si);
                const pickable = onPick && series[si] !== 'Other';
                return (
                  <g key={si} onClick={pickable ? () => onPick!(series[si]) : undefined} style={pickable ? { cursor: 'pointer' } : undefined}>
                    <title>{`${m.label} · ${series[si]} · ${fmt(v)}`}</title>
                    {/* side face */}
                    <polygon points={`${x + bw},${baseY} ${x + bw + depth},${baseY - depth} ${x + bw + depth},${top - depth} ${x + bw},${top}`} fill={shade(c, -0.28)} />
                    {/* top face */}
                    <polygon points={`${x},${top} ${x + depth},${top - depth} ${x + bw + depth},${top - depth} ${x + bw},${top}`} fill={shade(c, 0.28)} />
                    {/* front face */}
                    <rect x={x} y={top} width={bw} height={h} fill={c} />
                  </g>
                );
              })}
              <text x={gx + (series.length * (bw + barGap)) / 2 - barGap / 2} y={baseY + 14} textAnchor="middle" fontSize={9} fontWeight={600} fill="#334155">
                {m.label}
              </text>
            </g>
          );
        })}
        {/* axes */}
        <line x1={padL} y1={baseY} x2={padL + plotW} y2={baseY} stroke="#94a3b8" strokeWidth={1} />
        <line x1={padL} y1={padT} x2={padL} y2={baseY} stroke="#cbd5e1" strokeWidth={0.8} />
      </svg>
      {/* legend */}
      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 px-2 text-[11px] text-slate-600">
        {series.map((s, i) => (
          <span key={s} className="inline-flex items-center gap-1.5">
            <span className="inline-block size-2.5 rounded-sm" style={{ background: colorAt(i) }} />
            {s}
          </span>
        ))}
      </div>
    </div>
  );
}

export interface TrendMonth {
  ym: string;
  label: string;
  invoiced: number;
  received: number;
}

/** 12-month business flow: invoiced (billed) vs received (collected), side-by-side bars. */
export function TrendBars({ data, ccy }: { data: TrendMonth[]; ccy: 'USD' | 'INR' }) {
  if (!data.length || data.every((d) => !d.invoiced && !d.received)) return <NoData label="No invoices in the last 12 months yet" />;
  const fmt = (v: number) => (ccy === 'INR' ? compact(v) : v >= 1000 ? `${(v / 1000).toFixed(v >= 1e6 ? 0 : 1)}k` : String(Math.round(v)));
  return (
    <ResponsiveContainer width="100%" height={280}>
      <BarChart data={data} margin={{ top: 8, right: 8, left: 2, bottom: 0 }} barGap={2} barCategoryGap="22%">
        <defs>
          <linearGradient id="grad-inv" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#6366f1" />
            <stop offset="100%" stopColor="#4338ca" />
          </linearGradient>
          <linearGradient id="grad-rcv" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#10b981" />
            <stop offset="100%" stopColor="#047857" />
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" stroke="#eef2f7" vertical={false} />
        <XAxis dataKey="label" tick={{ fontSize: 10.5, fill: '#64748b' }} tickLine={false} axisLine={{ stroke: '#cbd5e1' }} interval={0} angle={-30} textAnchor="end" height={44} />
        <YAxis tickFormatter={fmt} tick={{ fontSize: 11, fill: '#94a3b8' }} tickLine={false} axisLine={false} width={44} />
        <Tooltip cursor={{ fill: '#f1f5f9' }} formatter={(v: number, name) => [money(v, ccy), name]} labelStyle={{ fontWeight: 600 }} />
        <Legend verticalAlign="top" height={26} iconType="circle" wrapperStyle={{ fontSize: 11.5 }} />
        <Bar name="Invoiced" dataKey="invoiced" fill="url(#grad-inv)" radius={[4, 4, 0, 0]} maxBarSize={26} />
        <Bar name="Received" dataKey="received" fill="url(#grad-rcv)" radius={[4, 4, 0, 0]} maxBarSize={26} />
      </BarChart>
    </ResponsiveContainer>
  );
}

/** Donut/pie with a legend and optional custom slice colours (e.g. semantic green/amber/red). */
export function PieDonut({ data, ccy, unit = 'money', colors, onPick }: { data: { name: string; value: number }[]; ccy: 'USD' | 'INR'; unit?: 'money' | 'mt'; colors?: string[]; onPick?: (name: string) => void }) {
  const clean = data.filter((d) => d.value > 0);
  if (!clean.length) return <NoData label="Nothing to show yet" />;
  const pal = colors ?? COLORS;
  const fmt = (v: number) => (unit === 'mt' ? `${v.toLocaleString('en-IN', { maximumFractionDigits: 2 })} MT` : money(v, ccy));
  return (
    <ResponsiveContainer width="100%" height={260}>
      <PieChart>
        <Pie data={clean} dataKey="value" nameKey="name" innerRadius={58} outerRadius={92} paddingAngle={2} stroke="#fff" strokeWidth={1.5} onClick={onPick ? (d: { name?: string }) => d?.name && onPick(d.name) : undefined} style={onPick ? { cursor: 'pointer' } : undefined}>
          {clean.map((_, i) => (
            <Cell key={i} fill={pal[i % pal.length]} />
          ))}
        </Pie>
        <Tooltip formatter={(v: number, n) => [fmt(v), n]} />
        <Legend verticalAlign="bottom" height={28} iconType="circle" wrapperStyle={{ fontSize: 11.5 }} />
      </PieChart>
    </ResponsiveContainer>
  );
}
