import { Check } from 'lucide-react';

/**
 * The "saved" / "deleted" confirmation shown in the middle of the screen: a green card with a round tick,
 * a one-word title and what was saved underneath. "Commercial invoice RMM/EX/26-27/102 saved" becomes
 * title "Saved", line "Commercial invoice RMM/EX/26-27/102"; any other message is shown as the title.
 */
export function SavedToast({ message }: { message: string }) {
  const m = /^(.*\S)\s+(saved|deleted|restored|updated|created)$/i.exec(message.trim());
  const title = m ? m[2][0].toUpperCase() + m[2].slice(1).toLowerCase() : message;
  const detail = m ? m[1] : null;
  return (
    <div className="flex w-[var(--width)] justify-center">
      <div role="status" className="min-w-[180px] max-w-[340px] rounded-xl border border-emerald-300 bg-emerald-50 px-6 py-4 text-center shadow-lg">
        <div className="mx-auto mb-2 flex size-10 items-center justify-center rounded-full bg-emerald-600 text-white">
          <Check className="size-5" strokeWidth={3} />
        </div>
        <div className="text-[14px] font-semibold text-emerald-900">{title}</div>
        {detail && <div className="mt-0.5 break-words text-[12.5px] text-emerald-700">{detail}</div>}
      </div>
    </div>
  );
}
