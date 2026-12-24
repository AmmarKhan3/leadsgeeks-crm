"use client";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { Icon } from "./icons";
import { finderIndex, type FinderItem } from "@/app/(app)/finder-actions";
import { findItems } from "@/lib/finder-match";

const MAX = 8;
const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const noSub = () => () => {};
/**
 * The top-bar quick finder: opens on click or Cmd/Ctrl+K, searches the accounts the person can see (loaded on first
 * open), arrow keys and Enter to pick, opens the page without a full reload. "See all results" opens /accounts?q=.
 */
export function Finder({ placeholder }: { placeholder: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const [items, setItems] = useState<FinderItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const loading = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const mac = useSyncExternalStore(noSub, isMac, () => false);

  const load = () => {
    if (items || loading.current) return;
    loading.current = true;
    finderIndex()
      .then((r) => { setItems(r); setFailed(false); })
      .catch(() => setFailed(true))
      .finally(() => { loading.current = false; });
  };
  const show = () => { setOpen(true); load(); };
  const close = () => { setOpen(false); setSel(0); };

  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen(true);
        load();
        input.current?.focus();
        input.current?.select();
      }
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) {
        setOpen(false);
        setSel(0);
      }
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [open]);

  const hits = useMemo(() => (items ? findItems(items, q) : []), [items, q]);
  const shown = hits.slice(0, MAX);
  const all = q.trim() ? { href: `/accounts?q=${encodeURIComponent(q.trim())}` } : null;
  const count = shown.length + (all ? 1 : 0);
  const go = (href: string) => { close(); setQ(""); input.current?.blur(); router.push(href); };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); show(); setSel((s) => (count ? (s + 1) % count : 0)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => (count ? (s - 1 + count) % count : 0)); }
    else if (e.key === "Escape") { close(); input.current?.blur(); }
    else if (e.key === "Enter") {
      e.preventDefault();
      if (sel < shown.length) go(shown[sel].href);
      else if (all) go(all.href);
    }
  };

  return (
    <div className="search finder" ref={box} role="search">
      <Icon n="search" />
      <input
        ref={input}
        type="search"
        placeholder={placeholder}
        aria-label="Find an account or login"
        role="combobox"
        aria-expanded={open}
        aria-controls="finder-list"
        aria-autocomplete="list"
        aria-activedescendant={open && count ? `finder-${sel}` : undefined}
        value={q}
        onFocus={show}
        onClick={show}
        onChange={(e) => { setQ(e.target.value); setSel(0); show(); }}
        onKeyDown={onKey}
      />
      <kbd className="finder-kbd" aria-hidden>{mac ? "⌘K" : "Ctrl K"}</kbd>
      {open ? (
        <div className="finder-menu" id="finder-list" role="listbox">
          {!items ? (
            <div className="finder-note">{failed ? "Could not load the list. Close and try again." : "Loading…"}</div>
          ) : !shown.length ? (
            <div className="finder-note">{q.trim() ? "Nothing matches." : "No accounts yet."}</div>
          ) : (
            shown.map((it, i) => (
              <button key={`${it.kind}-${it.id}`} id={`finder-${i}`} role="option" aria-selected={sel === i} type="button" className={`finder-item ${sel === i ? "sel" : ""}`} onMouseEnter={() => setSel(i)} onClick={() => go(it.href)}>
                <Icon n={it.kind === "login" ? "key" : "accounts"} />
                <span><b>{it.title}</b><span className="sub">{it.kind === "login" ? `Login · ${it.sub}` : it.sub}</span></span>
              </button>
            ))
          )}
          {all ? (
            <button id={`finder-${shown.length}`} role="option" aria-selected={sel === shown.length} type="button" className={`finder-item all ${sel === shown.length ? "sel" : ""}`} onMouseEnter={() => setSel(shown.length)} onClick={() => go(all.href)}>
              <Icon n="search" />
              <span>See all results for “{q.trim()}”</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
