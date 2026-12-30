"use client";
import { useEffect, useState } from "react";
import { collection, onSnapshot, Query, DocumentReference, DocumentData } from "firebase/firestore";
import { fb } from "./firebase";

export type Row<T = DocumentData> = T & { id: string };

/** Live list from Firestore. Pass null to skip. */
export function useLive<T = DocumentData>(q: Query | null, deps: unknown[]): { rows: Row<T>[]; loading: boolean; error: string | null } {
  const [rows, setRows] = useState<Row<T>[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!q) { setRows([]); setLoading(false); return; }
    setLoading(true);
    return onSnapshot(
      q,
      (s) => { setRows(s.docs.map((d) => ({ id: d.id, ...(d.data() as T) }))); setLoading(false); setError(null); },
      (e) => { setError(e.message); setLoading(false); }
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { rows, loading, error };
}

/** Live single document. */
export function useLiveDoc<T = DocumentData>(ref: DocumentReference | null, deps: unknown[]): Row<T> | null | undefined {
  const [row, setRow] = useState<Row<T> | null | undefined>(undefined);
  useEffect(() => {
    if (!ref) { setRow(null); return; }
    return onSnapshot(ref, (d) => setRow(d.exists() ? ({ id: d.id, ...(d.data() as T) }) : null), () => setRow(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return row;
}

/** Ticks every `ms` so timers on screen stay current. */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** Splits a list into chunks of 30 (Firestore's limit for "in" filters). */
export function chunks<T>(a: T[], n = 30): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n));
  return out;
}

/** All posts of the company (everyone in the company may read post names). */
export interface PostDoc { name: string; lat: number | null; lng: number | null; radiusM: number; photoRequired?: boolean; breaksOn?: boolean; unpaidBreaks?: boolean; lateAlerts?: boolean; noShowAlerts?: boolean; active?: boolean; address?: string; accountId?: string | null }
export function usePosts(cid: string) {
  const r = useLive<PostDoc>(collection(fb().db, `companies/${cid}/posts`), [cid]);
  const sorted = [...r.rows].sort((a, b) => a.name.localeCompare(b.name));
  const name = (id: string) => sorted.find((p) => p.id === id)?.name ?? id;
  return { posts: sorted, loading: r.loading, name };
}
