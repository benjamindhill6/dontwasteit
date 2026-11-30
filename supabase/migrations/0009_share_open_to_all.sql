-- SHARE food is open to every pantry right away.
--
-- SHARE does not restrict its food to SHARE client pantries the way Philabundance does. Pantries
-- can still say they are a SHARE client, and a post can still be marked as SHARE food (it shows
-- the SHARE badge), but a SHARE post is seen by, and alerts, every pantry from the moment it is
-- posted, the same as a post with no provider. Philabundance posts keep their 2-hour
-- clients-only window.

-- ---------------------------------------------------------------- visibility

create or replace function can_view_post(p_post uuid) returns boolean language sql stable security definer set search_path = public as $$
  select is_platform_admin() or exists (
    select 1
    from posts p
    join organizations v on v.id = my_org_id()
    where p.id = p_post and (
      p.org_id = v.id
      or exists (select 1 from claims c where c.post_id = p.id and c.claimer_org_id = v.id)
      or (
        p.status = 'live' and p.expires_at > now() and v.type = 'pantry'
        and (
          p.source <> 'philabundance'
          or p.created_at + interval '2 hours' <= now()
          or v.is_philabundance
        )
        and (p.type = 'need' or exists (
          select 1 from post_options(p.id, v.id) o where o.pickup or o.delivery))
      )
    )
  )
$$;

-- ---------------------------------------------------------------- alerts

-- Alert pantries to a live surplus post, filtered.
--   p_phase 'new'         at posting: everyone who can see it now (Philabundance posts: clients only)
--   p_phase 'window_open' Philabundance window ended: the pantries that were held back
--   p_phase 'released'    a claim was released: everyone who can see it, except p_skip_org
create or replace function enqueue_offer_alerts(p_post uuid, p_phase text, p_skip_org uuid default null)
returns int language plpgsql security definer set search_path = public as $$
declare
  p posts;
  v_poster organizations;
  v_cats text[];
  v_summary text;
  v_n int;
begin
  select * into p from posts where id = p_post;
  if p.id is null or p.type <> 'surplus' or p.status <> 'live' or p.expires_at <= now() then return 0; end if;
  select * into v_poster from organizations where id = p.org_id;

  select array_agg(distinct li.category::text) into v_cats
  from line_items li where li.post_id = p.id and line_remaining(li.id) > 0;
  if v_cats is null then return 0; end if;   -- nothing left to offer
  v_summary := post_summary(p.id);

  insert into alerts (person_id, kind, title, body, url, post_id)
  select per.id, 'new_offer',
    case p.source when 'philabundance' then 'Philabundance food from ' when 'share' then 'SHARE food from ' else 'New food from ' end
      || v_poster.name,
    v_summary || ' · '
      || case when o.pickup and o.delivery then 'Pickup or delivery'
              when o.delivery then 'Delivery to you' else 'Pickup' end
      || coalesce(' · ' || round(miles_between(v_poster.lat, v_poster.lng, v.lat, v.lng)::numeric, 1) || ' mi', ''),
    '/offers?post=' || p.id || '&from=alert',
    p.id
  from organizations v
  cross join lateral post_options(p.id, v.id) o
  join people per on per.org_id = v.id and per.active
  where v.type = 'pantry' and v.active and v.id <> p.org_id
    and v.id is distinct from p_skip_org
    and (o.pickup or o.delivery)
    and case p_phase
          when 'window_open' then
            -- The pantries held back: everyone but that provider's clients. Only Philabundance
            -- posts reach this now, apart from the one-time SHARE catch-up below.
            not ((p.source = 'philabundance' and v.is_philabundance) or (p.source = 'share' and v.is_share))
          else
            p.source <> 'philabundance' or p.created_at + interval '2 hours' <= now()
            or v.is_philabundance
        end
    and not exists (select 1 from claims c where c.post_id = p.id and c.claimer_org_id = v.id
                    and c.status not in ('completed', 'released'))
    and offer_alert_allowed(v.notif_rules, per.notif_prefs, v_cats, o.pickup, o.delivery, now());
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- Every minute: Philabundance posts whose 2-hour window just ended go out to everyone else.
create or replace function open_provider_windows() returns int language plpgsql security definer set search_path = public as $$
declare r record; v_n int := 0;
begin
  for r in
    update posts set window_alerts_at = now()
    where source = 'philabundance' and window_alerts_at is null and created_at + interval '2 hours' <= now()
    returning id
  loop
    v_n := v_n + enqueue_offer_alerts(r.id, 'window_open');
  end loop;
  return v_n;
end $$;

-- SHARE posts still inside their old 2-hour window: the pantries that were held back hear about
-- them now, and nothing waits on that window any more.
do $$
declare r record;
begin
  for r in
    update posts set window_alerts_at = now()
    where source = 'share' and window_alerts_at is null
    returning id
  loop
    begin
      perform enqueue_offer_alerts(r.id, 'window_open');
    exception when others then
      raise warning 'share window backfill: %', sqlerrm;
    end;
  end loop;
end $$;
