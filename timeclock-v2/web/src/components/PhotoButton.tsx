"use client";
import { useRef } from "react";
import { compressPhoto } from "@/lib/device";

/** Opens the front camera and returns a small JPEG. */
export function PhotoButton({ photo, onPhoto, label = "Take photo" }: { photo: Blob | null; onPhoto: (b: Blob | null) => void; label?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const url = photo ? URL.createObjectURL(photo) : null;
  return (
    <div className="flex items-center gap-3">
      <input
        ref={input}
        type="file"
        accept="image/*"
        capture="user"
        className="hidden"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) onPhoto(await compressPhoto(f));
        }}
      />
      {url ? (
        <img src={url} alt="Your photo" className="h-20 w-20 rounded-xl object-cover" />
      ) : (
        <div className="flex h-20 w-20 items-center justify-center rounded-xl bg-slate-100 text-xs text-slate-500">No photo</div>
      )}
      <button type="button" onClick={() => input.current?.click()} className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-semibold">
        {photo ? "Retake" : label}
      </button>
    </div>
  );
}
