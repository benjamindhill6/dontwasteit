-- Tax paperwork for donated food.
--
-- 1. Every pantry carries its legal name and EIN, so a donor's report can name the charity that
--    received the food. A pantry run by a church often uses the church's legal name and EIN.
--    Existing pantries get placeholder EINs (00-prefix, which the IRS never issues) because the
--    app is still in test mode; real ones are entered on the pantry profile.
-- 2. Donors can record what each item cost them (optional), per unit, visible only to them and admins.
-- 3. donation_acknowledgments() lets a donor see, for each pantry that received its food, when a
--    contact of that pantry first accepted the User Agreement version that includes the
--    "care of the needy, not sold or traded, nothing given in exchange" terms.

-- ---------------------------------------------------------------- pantry legal name and EIN

alter table organizations add column legal_name text, add column ein text;

update organizations o
set legal_name = coalesce(nullif(btrim(o.legal_name), ''), o.name),
    ein = coalesce(o.ein, '00-' || lpad(n.rn::text, 7, '0'))
from (select id, row_number() over (order by created_at, id) as rn from organizations where type = 'pantry') n
where n.id = o.id;

alter table organizations add constraint pantry_tax_id check (
  type <> 'pantry' or (
    legal_name is not null and btrim(legal_name) <> '' and ein ~ '^[0-9]{2}-[0-9]{7}$'
  )
);

-- ---------------------------------------------------------------- donor's cost per unit

-- Kept in its own table, not on line_items, because line items are visible to pantries that can
-- see or claimed the post. Only the posting organization and platform admins can read a cost.
create table donation_costs (
  line_item_id uuid primary key references line_items (id) on delete cascade,
  org_id uuid not null references organizations (id),
  unit_cost numeric not null check (unit_cost >= 0),
  updated_at timestamptz not null default now(),
  updated_by uuid references people (id)
);
create index on donation_costs (org_id);

alter table donation_costs enable row level security;
create policy donation_costs_read on donation_costs for select to authenticated
  using (org_id = my_org_id() or is_platform_admin());
-- No write policies: set_unit_cost below is the only way in.

-- Set (or, with null, clear) what one unit of a line item cost the organization that posted it.
create function set_unit_cost(p_line uuid, p_cost numeric) returns void
language plpgsql security definer set search_path = public as $$
declare v_org uuid;
begin
  select p.org_id into v_org from line_items li join posts p on p.id = li.post_id where li.id = p_line;
  if v_org is null or v_org is distinct from my_org_id() then
    raise exception 'Only the organization that posted this food can set its cost';
  end if;
  if p_cost is null then
    delete from donation_costs where line_item_id = p_line;
    return;
  end if;
  if p_cost < 0 then raise exception 'Cost can''t be negative'; end if;
  insert into donation_costs (line_item_id, org_id, unit_cost, updated_by)
  values (p_line, v_org, round(p_cost, 2), auth.uid())
  on conflict (line_item_id) do update
    set unit_cost = excluded.unit_cost, updated_at = now(), updated_by = excluded.updated_by;
end $$;

revoke execute on function set_unit_cost(uuid, numeric) from public, anon;
grant execute on function set_unit_cost(uuid, numeric) to authenticated;

-- ---------------------------------------------------------------- recipient acknowledgments

-- For each pantry that has completed a claim on p_poster's posts: the first time any of its
-- contacts accepted a User Agreement version at or after p_since (the first version with the
-- donation terms). accepted_at is null when nobody there has accepted it yet.
create function donation_acknowledgments(p_poster uuid, p_since text)
returns table (org_id uuid, accepted_at timestamptz, accepted_by text, version text)
language sql stable security definer set search_path = public as $$
  select r.id, a.accepted_at, a.name, a.version
  from (
    select distinct c.claimer_org_id as id
    from claims c join posts p on p.id = c.post_id
    where p.org_id = p_poster and c.status = 'completed'
  ) r
  left join lateral (
    select ag.accepted_at, pe.name, ag.version
    from agreements ag join people pe on pe.id = ag.person_id
    where pe.org_id = r.id and ag.document = 'terms' and ag.version >= p_since
    order by ag.accepted_at
    limit 1
  ) a on true
  where is_platform_admin() or p_poster = my_org_id()
$$;

revoke execute on function donation_acknowledgments(uuid, text) from public, anon;
grant execute on function donation_acknowledgments(uuid, text) to authenticated;
