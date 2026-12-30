"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "@/lib/session";
import { errMsg } from "@/lib/api";
import { store } from "@/lib/device";
import { Branding, getBranding, normalizeCode } from "@/lib/branding";
import { PinPad } from "@/components/PinPad";

/**
 * One app for every company. First visit on a phone: the officer types the company code once.
 * The company's logo and name then appear, and from then on the phone opens straight to the PIN pad.
 */
export default function Login() {
  const { ready, user, login } = useSession();
  const router = useRouter();
  const [brand, setBrand] = useState<Branding | null>(null);
  const [checking, setChecking] = useState(true);
  const [codeInput, setCodeInput] = useState("");
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A company code in the link (e.g. https://app.example.com/login/?c=pgs) fills itself in.
  useEffect(() => {
    const fromLink = new URLSearchParams(window.location.search).get("c");
    const saved = fromLink || store.get("tc.company");
    if (!saved) { setChecking(false); return; }
    getBranding(saved)
      .then((b) => { if (b) { setBrand(b); store.set("tc.company", b.code); } })
      .catch(() => undefined)
      .finally(() => setChecking(false));
  }, []);

  useEffect(() => {
    if (ready && user) router.replace("/clock/");
  }, [ready, user, router]);

  async function findCompany() {
    const code = normalizeCode(codeInput);
    if (!code) return;
    setBusy(true);
    setError(null);
    try {
      const b = await getBranding(code);
      if (!b) { setError("We couldn't find that company code. Check with your supervisor."); return; }
      setBrand(b);
      store.set("tc.company", b.code);
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  async function submitPin() {
    if (busy || pin.length < 4 || !brand) return;
    setBusy(true);
    setError(null);
    try {
      await login(brand.code, pin);
    } catch (e) {
      setError(errMsg(e));
      setPin("");
    } finally {
      setBusy(false);
    }
  }

  function changeCompany() {
    store.del("tc.company");
    setBrand(null);
    setPin("");
    setCodeInput("");
    setError(null);
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-navy-950 px-6 py-10 text-white">
      <div className="w-full max-w-xs">
        {checking ? (
          <div className="flex justify-center py-20"><span className="h-8 w-8 animate-spin rounded-full border-4 border-white/30 border-t-white" /></div>
        ) : !brand ? (
          <>
            <h1 className="mb-1 text-center text-3xl font-extrabold tracking-tight">Welcome</h1>
            <p className="mb-8 text-center text-sm text-white/60">Enter your company code. You only need to do this once on this phone.</p>
            <form onSubmit={(e) => { e.preventDefault(); findCompany(); }}>
              <input
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value)}
                autoCapitalize="none"
                autoCorrect="off"
                autoComplete="organization"
                aria-label="Company code"
                placeholder="Company code"
                className="w-full rounded-xl bg-white/10 px-4 py-4 text-center text-xl tracking-wide text-white placeholder:text-white/30 focus:outline-none focus:ring-2 focus:ring-brand"
              />
              <button type="submit" disabled={busy || !codeInput.trim()} className="mt-4 h-14 w-full rounded-2xl bg-brand text-lg font-bold disabled:opacity-40">
                {busy ? "Checking…" : "Continue"}
              </button>
            </form>
          </>
        ) : (
          <>
            <div className="mb-6 flex flex-col items-center">
              {brand.logoUrl ? (
                <img src={brand.logoUrl} alt={`${brand.name} logo`} className="mb-3 h-24 w-24 rounded-2xl bg-white object-contain p-2" />
              ) : (
                <div className="mb-3 flex h-24 w-24 items-center justify-center rounded-2xl bg-white/10 text-4xl font-extrabold">
                  {brand.name.slice(0, 1).toUpperCase()}
                </div>
              )}
              <h1 className="text-center text-2xl font-extrabold tracking-tight">{brand.name}</h1>
              <p className="mt-1 text-sm text-white/60">Enter your PIN</p>
            </div>
            <PinPad value={pin} onChange={setPin} onSubmit={submitPin} disabled={busy} />
            {busy && <p className="mt-5 text-center text-sm text-white/60">Signing in…</p>}
            <button onClick={changeCompany} className="mx-auto mt-8 block text-xs text-white/50 underline">
              Not {brand.name}? Change company
            </button>
          </>
        )}

        {error && <p className="mt-5 rounded-xl bg-red-500/15 px-4 py-3 text-center text-sm text-red-200">{error}</p>}
        <a href="/privacy.html" className="mt-10 block text-center text-xs text-white/40 underline">Privacy</a>
      </div>
    </div>
  );
}
