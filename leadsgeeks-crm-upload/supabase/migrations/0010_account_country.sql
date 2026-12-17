-- Accounts can be in the United States or Canada.
-- country: 'US' (default, and every existing account) or 'CA'. state holds a US state or a Canadian
-- province/territory code (no code is in both lists); zip holds a US ZIP (12345 / 12345-6789) or a
-- Canadian postal code stored uppercase with the space (A1A 1A1). The app (src/lib/address.ts) applies the
-- same rules; these checks are the backstop.

alter table accounts add column if not exists country char(2) not null default 'US';

alter table accounts drop constraint if exists accounts_country_check;
alter table accounts add constraint accounts_country_check check (country in ('US', 'CA'));

-- a Canadian account has a province, a US account does not
alter table accounts drop constraint if exists accounts_region_country_check;
alter table accounts add constraint accounts_region_country_check check (
  state is null
  or (country = 'CA') = (state in ('AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT'))
) not valid;

alter table accounts drop constraint if exists accounts_zip_format_check;
alter table accounts add constraint accounts_zip_format_check check (
  zip is null
  or (country = 'US' and zip ~ '^[0-9]{5}(-[0-9]{4})?$')
  or (country = 'CA' and zip ~ '^[A-Z][0-9][A-Z] [0-9][A-Z][0-9]$')
) not valid;

-- Rows saved before this migration are left exactly as they are. The checks above apply to every new or changed
-- row; they are also made to cover the old rows only when every old row already passes (nothing is rewritten).
do $$
begin
  if not exists (select 1 from accounts where not (state is null or (country = 'CA') = (state in ('AB', 'BC', 'MB', 'NB', 'NL', 'NS', 'NT', 'NU', 'ON', 'PE', 'QC', 'SK', 'YT')))) then
    alter table accounts validate constraint accounts_region_country_check;
  end if;
  if not exists (select 1 from accounts where not (zip is null or (country = 'US' and zip ~ '^[0-9]{5}(-[0-9]{4})?$') or (country = 'CA' and zip ~ '^[A-Z][0-9][A-Z] [0-9][A-Z][0-9]$'))) then
    alter table accounts validate constraint accounts_zip_format_check;
  end if;
end $$;
