-- 0018: the client Timeline is read-only (part 3E). Removes rights only; no row is changed.
--
-- The Timeline reads change_log and login_reveals. Row-level security already had no update or delete policy on
-- them, but signed-in users still held the table rights (and TRUNCATE, which row-level security does not cover).
-- Now nobody signed in can edit, delete or empty them. change_log keeps its insert rule (people log their own
-- edits as themselves). login_reveals rows are written only by vault_reveal() (a security-definer function), so
-- signed-in users can no longer insert them directly either, which stops anyone faking an "opened" row.
-- Deleting a client still removes its rows (the foreign keys cascade with the table owner's rights).

revoke update, delete, truncate, trigger, references on change_log from authenticated, anon;
revoke insert on change_log from anon;
revoke insert, update, delete, truncate, trigger, references on login_reveals from authenticated, anon;
drop policy if exists reveals_insert on login_reveals;
