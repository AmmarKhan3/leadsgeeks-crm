import type { Role } from "@/lib/constants";

export function perms(role: Role) {
  return {
    seesAll: role === "admin" || role === "lead",
    billing: role === "admin" || role === "cs",
    reassign: role === "admin" || role === "lead",
    /** may upload reports on some clients (which ones: canUploadReport) */
    upload: role === "admin" || role === "lead" || role === "backend",
    editChecklist: role !== "sales",
    addNote: role !== "sales",
    create: role === "admin" || role === "lead" || role === "cs",
    manageUsers: role === "admin",
    importData: role === "admin",
    editAccount: role !== "sales",
    approve: role === "admin",
  };
}

export type AccountTeam = { cs_id: string | null; lead_id: string | null; backend: { user_id: string }[] };

/**
 * Who may upload, replace and delete a client's monthly reports: admins, every team lead, and the backend people
 * on the client's team. CS and Sales only view. The database has the same rule (can_upload_report, 0023).
 */
export function canUploadReport(me: { id: string; role: Role }, a: Pick<AccountTeam, "backend">): boolean {
  return me.role === "admin" || me.role === "lead" || (me.role === "backend" && a.backend.some((b) => b.user_id === me.id));
}

export { vaultAccess } from "./vault-core";
