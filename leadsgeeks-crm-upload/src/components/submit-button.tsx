"use client";
import { useFormStatus } from "react-dom";

/**
 * A form's submit button that switches off while its form is saving, so a second click (or Enter) cannot send
 * the same thing twice. Works inside server-rendered forms too. `pendingLabel` replaces the text while saving.
 */
export function SubmitButton({ children, pendingLabel, disabled, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { pendingLabel?: React.ReactNode }) {
  const { pending } = useFormStatus();
  return (
    <button {...rest} type="submit" disabled={pending || disabled} aria-busy={pending || undefined}>
      {pending && pendingLabel ? pendingLabel : children}
    </button>
  );
}
