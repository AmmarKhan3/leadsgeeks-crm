"use client";
import { useLinkStatus } from "next/link";

/**
 * Put inside a <Link>: while that link's page is loading it gets the "pending" class, which the CSS uses to show
 * the clicked menu item or tab as chosen straight away (globals.css, ".lk.pending").
 */
export function LinkPending({ children }: { children: React.ReactNode }) {
  const { pending } = useLinkStatus();
  return <span className={`lk ${pending ? "pending" : ""}`} aria-busy={pending || undefined}>{children}</span>;
}
