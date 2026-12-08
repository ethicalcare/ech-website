-- Forward-only: preserves all badge records and the existing RPC privileges.
begin;
create or replace function public.ech_badge_demo_status(p_token text) returns jsonb
language plpgsql volatile security definer set search_path='' as $$
declare badge_name text;
begin
  perform pg_catalog.set_config('response.headers','[{"Cache-Control":"no-store"},{"Referrer-Policy":"no-referrer"},{"X-Robots-Tag":"noindex"}]',true);
  select m.display_name into badge_name
    from public.ech_badge_demo_config c join public.ech_badge_demo_tokens b on true
    join public.ech_memberships m on m.user_id=b.subject_id and m.active and m.operational_role in ('staff','manager') and not m.application_admin and not m.technical_admin
   where (m.operational_role='manager' or exists (select 1 from public.ech_staff_profiles p where p.staff_id=b.subject_id))
     and c.singleton and c.enabled and b.active and p_token ~ '^[0-9a-f]{64}$' and b.token=p_token
     -- Some account onboarding labels fall back to email; never publish those.
     and length(trim(m.display_name)) between 1 and 160 and m.display_name !~ '[[:cntrl:]@]';
  if badge_name is null then return jsonb_build_object('status','invalid'); end if;
  return jsonb_build_object('status','active','name',badge_name);
end;
$$;
commit;
