/** Per-company badge colour on a light surface (RMM green, Pragati amber, Dudani blue). */
export function companyBadge(code?: string): string {
  switch ((code ?? '').toUpperCase()) {
    case 'RMM':
      return 'bg-emerald-500/15 text-emerald-700 ring-emerald-500/30';
    case 'PRAGATI':
      return 'bg-amber-400/20 text-amber-700 ring-amber-500/30';
    case 'DUDANI':
      return 'bg-sky-500/15 text-sky-700 ring-sky-500/30';
    default:
      return 'bg-slate-100 text-slate-500 ring-slate-300/60';
  }
}

/** Company "logo": the code initials in the company's own brand colour. */
export function CompanyLogo({ code, name }: { code: string; name?: string }) {
  return (
    <span
      className={`flex size-7 shrink-0 items-center justify-center rounded-md font-mono text-[11px] font-semibold ring-1 ${companyBadge(code)}`}
      title={name ?? code}
      aria-hidden
    >
      {code.slice(0, 3)}
    </span>
  );
}
