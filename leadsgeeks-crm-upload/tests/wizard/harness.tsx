// Browser harness for the New account wizard: the real NewAccountForm, with the server action replaced by a stub
// that records calls (see tests/new-account-wizard.test.ts). Bundled by esbuild; never part of the app.
import { createRoot } from "react-dom/client";
import { NewAccountForm } from "@/app/(app)/accounts/new/form";
import type { Profile } from "@/lib/supabase/server";

const role = (new URLSearchParams(location.search).get("role") ?? "admin") as Profile["role"];
const p = (id: string, name: string, r: Profile["role"]): Profile => ({ id, name, email: `${id}@x.test`, role: r, active: true, username: null, department: null });
const team = [p("u-admin", "Ada Admin", "admin"), p("u-lead", "Lee Lead", "lead"), p("u-cs", "Cass CS", "cs"), p("u-be", "Ben Backend", "backend"), p("u-sales", "Sal Sales", "sales")];
const me = team.find((u) => u.role === role)!;
createRoot(document.getElementById("root")!).render(<NewAccountForm me={me} team={team} />);
