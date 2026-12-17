import { getProfile } from "@/lib/supabase/server";
import { listTeam } from "@/lib/data";
import { buildTemplate } from "@/lib/import-template-xlsx";

export const dynamic = "force-dynamic";

/** The client import template, generated from the app's own lists on every download. Admins only. */
export async function GET() {
  const me = await getProfile();
  if (!me || me.role !== "admin") return new Response("Admins only", { status: 403 });
  const team = (await listTeam()).filter((u) => u.active).map((u) => u.name);
  const out = buildTemplate(team);
  return new Response(new Uint8Array(out), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="LeadsGeeks client import template.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
