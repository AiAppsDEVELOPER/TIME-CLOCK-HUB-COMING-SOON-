"use client";
import { useEffect } from "react";

/** Big number pad for PIN entry, usable with gloves on. */
export function PinPad({ value, onChange, onSubmit, max = 8, disabled }: {
  value: string; onChange: (v: string) => void; onSubmit: () => void; max?: number; disabled?: boolean;
}) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (disabled) return;
      if (/^\d$/.test(e.key) && value.length < max) onChange(value + e.key);
      else if (e.key === "Backspace") onChange(value.slice(0, -1));
      else if (e.key === "Enter" && value.length >= 4) onSubmit();
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [value, onChange, onSubmit, max, disabled]);

  const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "clear", "0", "go"];
  return (
    <div>
      <div className="mb-6 flex h-12 items-center justify-center gap-3" aria-live="polite" aria-label={`${value.length} digits entered`}>
        {Array.from({ length: Math.max(4, value.length) }).map((_, i) => (
          <span key={i} className={`h-4 w-4 rounded-full ${i < value.length ? "bg-white" : "border-2 border-white/40"}`} />
        ))}
      </div>
      <div className="grid grid-cols-3 gap-3">
        {keys.map((k) => {
          if (k === "clear") return <button key={k} disabled={disabled} onClick={() => onChange("")} className="h-16 rounded-2xl text-sm font-semibold text-white/70 active:bg-white/10">Clear</button>;
          if (k === "go") return <button key={k} disabled={disabled || value.length < 4} onClick={onSubmit} className="h-16 rounded-2xl bg-brand text-lg font-bold text-white disabled:opacity-40">Enter</button>;
          return (
            <button key={k} disabled={disabled} onClick={() => value.length < max && onChange(value + k)} className="h-16 rounded-2xl bg-white/10 text-2xl font-semibold text-white active:bg-white/25">
              {k}
            </button>
          );
        })}
      </div>
    </div>
  );
}
