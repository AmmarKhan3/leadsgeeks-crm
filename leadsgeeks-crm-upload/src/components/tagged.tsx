import { tagParts, type TagPerson } from "@/lib/mentions-core";

/**
 * A saved note's text with recognised @tags highlighted (same matching as the server, mentions-core). React
 * escapes every part, so a note can never add HTML.
 */
export function Tagged({ text, people }: { text: string; people: TagPerson[] }) {
  if (!text.includes("@")) return <>{text}</>;
  return (
    <>
      {tagParts(text, people).map((p, i) =>
        p.person ? (
          <span key={i} className="mention" title={p.person.name}>{p.text}</span>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

/** Profiles as tag candidates; `canSee` does not matter for highlighting. */
export const asTagPeople = (team: { id: string; name: string; username?: string | null; role?: string; active?: boolean }[]): TagPerson[] =>
  team.map((u) => ({ id: u.id, name: u.name, username: u.username ?? null, role: u.role, active: u.active !== false, canSee: true }));
