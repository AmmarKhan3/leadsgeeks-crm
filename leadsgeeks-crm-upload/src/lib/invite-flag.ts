// Pure (no imports, tested in tests/). Display-only user_metadata flag: while it is set, Supabase's "Reset password"
// email is worded as the invitation ("You're invited to LeadsGeeks CRM" / "Set your password"), see
// supabase/templates/reset-password.*. It changes wording only, never access (people can edit their own
// user_metadata). Set when someone is invited, cleared when they choose a password.
export const INVITE_FLAG = "crm_invite";

/** Never signed in, or invited and has not chosen a password yet: they should get the invitation, not a reset. */
export const needsInvitation = (u: { last_sign_in_at?: string | null; user_metadata?: Record<string, unknown> | null }) =>
  !u.last_sign_in_at || u.user_metadata?.[INVITE_FLAG] === true;

/** user_metadata change that ends the invitation once a password is chosen (null deletes the key), or null. */
export const clearInviteFlag = (meta: Record<string, unknown> | null | undefined) =>
  meta && INVITE_FLAG in meta ? { [INVITE_FLAG]: null } : null;
