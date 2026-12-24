-- 0014: the client page's tab badges in one call. Additive only: no rows or policies change.
-- SECURITY INVOKER, so every count goes through the caller's own row-level security: someone who cannot see the
-- account gets zeros, and other people's private notes are never counted (notes_read lets each person see only
-- their own private notes, exactly as the separate counts did).
-- The checklist comes back as each saved item's status ({item_key: status}); the app adds the items that have no
-- saved row yet (needed for this account's services -> pending), the same way the page always has.
create or replace function account_tab_counts(p_account uuid, p_last_month date)
returns table (statuses jsonb, reports int, has_last_month_report boolean, open_requests int, notes int, changes int)
language sql stable security invoker set search_path = public, pg_temp as $$
  select
    (select coalesce(jsonb_object_agg(c.item_key, c.status), '{}'::jsonb) from checklist_items c where c.account_id = p_account),
    (select count(*)::int from reports r where r.account_id = p_account),
    exists (select 1 from reports r where r.account_id = p_account and date_trunc('month', r.month) = date_trunc('month', p_last_month)),
    (select count(*)::int from notes n where n.account_id = p_account and n.kind = 'request' and n.status = 'open' and not n.is_private),
    (select count(*)::int from notes n where n.account_id = p_account),
    (select count(*)::int from change_log g where g.account_id = p_account)
$$;
revoke all on function account_tab_counts(uuid, date) from public, anon;
grant execute on function account_tab_counts(uuid, date) to authenticated;
