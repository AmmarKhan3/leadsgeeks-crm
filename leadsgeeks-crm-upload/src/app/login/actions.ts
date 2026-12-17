"use server";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { safeNext } from "@/lib/mfa";

export async function signIn(formData: FormData) {
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");
  const next = String(formData.get("next") ?? "/dashboard");
  const intent = formData.get("intent");
  const supabase = await createClient();

  if (intent === "reset") {
    if (!email) redirect("/login?error=" + encodeURIComponent("Enter your email first, then click Forgot password."));
    await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${process.env.NEXT_PUBLIC_APP_URL}/auth/callback?next=/reset-password` });
    redirect("/login?sent=1");
  }

  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) redirect("/login?error=" + encodeURIComponent("Wrong email or password."));
  // second step next: /mfa decides between the code screen, setup and a trusted browser
  redirect(`/mfa?next=${encodeURIComponent(safeNext(next))}`);
}

export async function signOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/login");
}
