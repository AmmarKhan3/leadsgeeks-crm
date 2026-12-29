"use client";
import { useId, useMemo, useRef, useState } from "react";
import { Avatar } from "@/components/ui";
import { Icon } from "@/components/icons";
import type { Role } from "@/lib/constants";
import { readTags, suggest, tagAtCaret, tagProblem, type Tag, type TagPerson } from "@/lib/mentions-core";

export const listNames = (names: string[]) => (names.length < 3 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

const ROLE_LABEL: Record<string, string> = { admin: "Admin", lead: "Team Lead", cs: "Customer Success", backend: "Backend", sales: "Sales" };

/**
 * A text box with @tagging, shared by the note box and Edit: typing "@" opens a list of the people who can open this
 * client; under the box, `notice` says who will be told (each caller has its own rule, from mentions-core), and
 * tags that will reach nobody get a plain warning with names to pick from. The server reads the tags the same way.
 */
export function TagField({ value, setValue, people, meId, notice, textarea, zone, over, between, onInput }: {
  value: string;
  setValue: (v: string) => void;
  people: TagPerson[];
  meId: string;
  /** the "Will notify …" line, from the tags as they stand */
  notice: (tags: Tag[]) => React.ReactNode;
  textarea: Omit<React.TextareaHTMLAttributes<HTMLTextAreaElement>, "value" | "onChange">;
  /** told the textarea element once it is on the page (to focus it) */
  onInput?: (el: HTMLTextAreaElement | null) => void;
  /** drag-and-drop props for the box (the note box only) */
  zone?: React.HTMLAttributes<HTMLDivElement>;
  over?: boolean;
  /** shown between the box and the notes under it (the attachment tray) */
  between?: React.ReactNode;
}) {
  const [caret, setCaret] = useState(0);
  const [sel, setSel] = useState(0);
  const [closedAt, setClosedAt] = useState<number | null>(null);
  const own = useRef<HTMLTextAreaElement>(null);
  const uid = useId();
  const listId = `${uid}-tags`;
  const whoId = `${uid}-who`;
  const { onKeyDown: outerKey, ...rest } = textarea;
  const setRef = (el: HTMLTextAreaElement | null) => {
    own.current = el;
    onInput?.(el);
  };

  const typing = tagAtCaret(value, caret);
  const open = !!typing && closedAt !== typing.start;
  const options = useMemo(() => (open && typing ? suggest(people, typing.query) : []), [open, typing, people]);
  const showList = open && options.length > 0;
  const active = Math.min(sel, Math.max(options.length - 1, 0));
  const tags = useMemo(() => readTags(value, people, meId), [value, people, meId]);
  // one line per problem; a tag still being typed is left alone until the list closes
  const problems = useMemo(() => {
    const seenKeys = new Set<string>();
    return tags.filter((t) => {
      if (showList && typing && t.start === typing.start) return false;
      const key = `${t.status}|${t.text.toLowerCase()}`;
      if (!tagProblem(t) || seenKeys.has(key)) return false;
      seenKeys.add(key);
      return true;
    });
  }, [tags, showList, typing]);

  // put the caret just after an inserted name (the textarea has the new text by the next frame)
  const place = (at: number) =>
    requestAnimationFrame(() => {
      own.current?.focus();
      own.current?.setSelectionRange(at, at);
      setCaret(at);
    });
  const pick = (p: TagPerson) => {
    if (!typing) return;
    const insert = `@${p.name} `;
    setValue(value.slice(0, typing.start) + insert + value.slice(caret).replace(/^\s/, ""));
    setSel(0);
    place(typing.start + insert.length);
  };
  const replaceTag = (t: Tag, p: TagPerson) => {
    const insert = `@${p.name}`;
    setValue(value.slice(0, t.start) + insert + value.slice(t.end));
    place(t.start + insert.length);
  };
  const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (showList) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        return setSel((active + 1) % options.length);
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        return setSel((active - 1 + options.length) % options.length);
      }
      if (e.key === "Enter" || e.key === "Tab") {
        // picks a name; never posts or saves
        e.preventDefault();
        return pick(options[active]);
      }
      if (e.key === "Escape") {
        // closes the list only (Escape again is the caller's: Edit asks to cancel)
        e.preventDefault();
        e.stopPropagation();
        return setClosedAt(typing!.start);
      }
    }
    outerKey?.(e);
  };
  const track = (e: React.SyntheticEvent<HTMLTextAreaElement>) => setCaret(e.currentTarget.selectionStart ?? 0);

  return (
    <>
      <div className={`textwrap ${over ? "drop-on" : ""}`} {...zone}>
        <textarea
          {...rest}
          ref={setRef}
          value={value}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={showList}
          aria-controls={listId}
          aria-activedescendant={showList ? `${listId}-${active}` : undefined}
          aria-describedby={whoId}
          onChange={(e) => {
            setValue(e.target.value);
            setCaret(e.target.selectionStart ?? 0);
            setSel(0);
            setClosedAt(null);
          }}
          onKeyDown={onKey}
          onKeyUp={track}
          onClick={track}
          onSelect={track}
          onBlur={() => typing && setClosedAt(typing.start)}
        />
        {over ? <div className="drop-hint" aria-hidden="true"><Icon n="paperclip" /> Drop to attach</div> : null}
        <ul id={listId} role="listbox" aria-label="People who can open this client" className="suggest tag-list" hidden={!showList}>
          {showList
            ? options.map((p, i) => (
                <li
                  key={p.id}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === active}
                  className={i === active ? "on" : ""}
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setSel(i)}
                  onClick={() => pick(p)}
                >
                  <Avatar name={p.name} role={p.role as Role} size="sm" />
                  <span className="tl-name">{p.name}</span>
                  <span className="role">{p.role ? ROLE_LABEL[p.role] ?? p.role : ""}</span>
                </li>
              ))
            : null}
        </ul>
      </div>
      {between}
      <div id={whoId} className="tag-notes small">
        {notice(tags)}
        {problems.map((t) => (
          <div key={`${t.start}-${t.status}`} className="tag-problem" role="note">
            <span>{tagProblem(t)}</span>
            {t.options.map((p) => (
              <button key={p.id} type="button" className="chip tag-pick" onClick={() => replaceTag(t, p)}>@{p.name}</button>
            ))}
          </div>
        ))}
      </div>
    </>
  );
}
