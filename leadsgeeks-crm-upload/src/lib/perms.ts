import type { Role } from "@/lib/constants";

export function perms(role: Role) {
  return {
    seesAll: role === "admin" || role === "lead",
    billing: role === "admin" || role === "cs",
    reassign: role === "admin" || role === "lead",
    upload: role === "admin" || role === "backend",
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

export { vaultAccess } from "./vault-core";
