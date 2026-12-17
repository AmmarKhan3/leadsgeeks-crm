-- LeadsGeeks CRM · new services (n8n, AI chat bot, AI receptionist) and the LeadsGeeks CMS platform
-- Existing accounts have no checklist rows for the new item keys. Add one row per account and item:
-- 'pending' when the account's services/platform need it (same rules as neededItems in src/lib/constants.ts), else 'none'.
-- Rows that already exist are left alone.

with needs(item_key, needs) as (
  values
    ('cms', array['*site']), ('hosting', array['*site']), ('domain', array['*site']), ('gbp', array['*']),
    ('ga', array['Local SEO', 'AI Search (GEO)', 'Website']), ('gsc', array['Local SEO', 'AI Search (GEO)']),
    ('fb', array['Local SEO', 'Reputation', 'Meta Ads']), ('linkedin', array[]::text[]), ('yelp', array['Reputation', 'Local SEO']),
    ('gads', array['Google Ads']), ('mads', array['Meta Ads']), ('lsa', array['LSA']),
    ('ghl', array['GHL Automation', 'AI Chat bot']), ('ghlauto', array['GHL Automation']), ('n8n', array['n8n Automation']),
    ('chatbot', array['AI Chat bot']), ('chatbotghl', array['AI Chat bot']),
    ('recept', array['AI Receptionist']), ('fwd', array['AI Receptionist']), ('cal', array['AI Receptionist']),
    ('cmssite', array['*cms']), ('cmsdomain', array['*cms'])
)
insert into checklist_items (account_id, item_key, status)
select a.id, n.item_key,
  case
    when '*' = any (n.needs)
      or ('*site' = any (n.needs) and a.platform <> 'No website yet')
      or ('*cms' = any (n.needs) and a.platform = 'LeadsGeeks CMS')
      or n.needs && a.services
    then 'pending'::check_status
    else 'none'::check_status
  end
from accounts a
cross join needs n
on conflict (account_id, item_key) do nothing;
