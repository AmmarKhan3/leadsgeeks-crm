"use server";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { logSecurity, newBackupCodes, resetMfa, sessionPassed } from "@/lib/mfa";

async function verifiedUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  if (!(await sessionPassed(supabase))) throw new Error("Finish two-step verification first");
  return user;
}

export async function regenerateBackupCodes(): Promise<string[]> {
  const user = await verifiedUser();
  const codes = await newBackupCodes(user.id);
  await logSecurity(user.id, "made new backup codes");
  return codes;
}

export async function resetMyAuthenticator() {
  const user = await verifiedUser();
  await resetMfa(user.id);
  await logSecurity(user.id, "reset their authenticator");
  redirect("/mfa/setup?next=/settings");
}
