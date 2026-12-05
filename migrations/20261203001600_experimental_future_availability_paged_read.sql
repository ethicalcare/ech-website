-- Opt-in read; legacy read remains unchanged. A continuation pins cutoff and
-- version, and fails closed if a save changed the collection between pages.
begin;
create function public.ech_staff_future_availability_read_v2(
  p_staff uuid, p_cutoff timestamptz default null,
  p_after timestamptz default null, p_version bigint default null
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor public.ech_memberships; target public.ech_memberships; manager boolean;
  cutoff timestamptz; current_version bigint; current_type text; history jsonb; upcoming jsonb;
begin
  if p_staff is null or public.ech_session_active() is not true then raise sqlstate 'PT403'; end if;
  select m.* into actor from public.ech_memberships m where m.user_id=auth.uid() and m.active;
  if not found then raise sqlstate 'PT403'; end if;
  select m.* into target from public.ech_memberships m where m.user_id=p_staff and m.active
    and m.operational_role='staff' and not m.application_admin and not m.technical_admin
    and not m.delegated_user_admin;
  if not found then raise sqlstate 'PT403'; end if;
  manager:=actor.application_admin or (actor.delegated_user_admin and actor.operational_role='manager'
    and not actor.technical_admin and public.ech_managed_account(target));
  if manager is not true and actor.user_id is distinct from p_staff then raise sqlstate 'PT403'; end if;
  if (p_cutoff is null and (p_after is not null or p_version is not null))
     or (p_cutoff is not null and (p_after is null or p_version is null))
     or (p_cutoff is not null and (not isfinite(p_cutoff) or p_cutoff>statement_timestamp() or not isfinite(p_after) or p_after>=p_cutoff))
     then raise sqlstate 'PT400'; end if;
  if not exists (select 1 from public.ech_staff_profiles where staff_id=p_staff) then return null; end if;
  cutoff:=coalesce(p_cutoff,statement_timestamp());
  select coalesce(a.version,0),coalesce(a.employment_type,'unclassified') into current_version,current_type
    from (select 1) seed left join public.ech_staff_future_availability a on a.staff_id=p_staff;
  if p_version is not null and p_version<>current_version then raise sqlstate 'PT409'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('start',q.starts_at,'end',q.ends_at,'kind',q.kind) order by q.starts_at),'[]'::jsonb)
    into history from (select w.starts_at,w.ends_at,w.kind from public.ech_staff_future_availability_windows w
      where w.staff_id=p_staff and w.starts_at<cutoff and (p_after is null or w.starts_at>p_after)
      order by w.starts_at limit 100) q;
  select coalesce(jsonb_agg(jsonb_build_object('start',q.starts_at,'end',q.ends_at,'kind',q.kind) order by q.starts_at),'[]'::jsonb)
    into upcoming from (select w.starts_at,w.ends_at,w.kind from public.ech_staff_future_availability_windows w
      where w.staff_id=p_staff and w.starts_at>=cutoff order by w.starts_at limit 101) q;
  if jsonb_array_length(upcoming)>100 then raise sqlstate 'PT409' using message='Editable availability exceeds supported capacity'; end if;
  return jsonb_build_object('version',current_version,'employmentType',current_type,'cutoff',cutoff,
    'history',history,'nextAfter',case when jsonb_array_length(history)=100 then history->99->'start' else null end,
    'windows',upcoming) || case when manager then jsonb_build_object('conflicts',coalesce((
      select jsonb_agg(jsonb_build_object('visitId',v.id,'status',v.status,'start',v.starts_at,'end',v.ends_at,
        'reason',case when exists (select 1 from public.ech_staff_future_availability_windows unavailable
          where unavailable.staff_id=p_staff and unavailable.kind='unavailable'
            and unavailable.starts_at<v.ends_at and unavailable.ends_at>v.starts_at)
          then 'unavailable_overlap' else 'missing_available_coverage' end) order by v.starts_at,v.id)
      from public.ech_schedule_visits v join public.ech_schedule_workers worker on worker.id=v.worker_id
      where worker.user_id=p_staff and v.status in ('Assigned','Confirmed','In progress')
        and (exists (select 1 from public.ech_staff_future_availability_windows unavailable
          where unavailable.staff_id=p_staff and unavailable.kind='unavailable'
            and unavailable.starts_at<v.ends_at and unavailable.ends_at>v.starts_at)
          or (current_type='casual' and not exists (select 1 from public.ech_staff_future_availability_windows available
            where available.staff_id=p_staff and available.kind='available'
              and available.starts_at<=v.starts_at and available.ends_at>=v.ends_at)))
    ),'[]'::jsonb)) else '{}'::jsonb end;
end;
$$;
revoke all on function public.ech_staff_future_availability_read_v2(uuid,timestamptz,timestamptz,bigint) from public,anon,authenticated,service_role;
do $$ declare item record; begin
  for item in select distinct r.rolname from pg_catalog.pg_proc p
    cross join lateral pg_catalog.aclexplode(coalesce(p.proacl,pg_catalog.acldefault('f',p.proowner))) acl
    join pg_catalog.pg_roles r on r.oid=acl.grantee
    where p.oid='public.ech_staff_future_availability_read_v2(uuid,timestamptz,timestamptz,bigint)'::regprocedure and acl.grantee<>p.proowner
  loop execute format('revoke all on function public.ech_staff_future_availability_read_v2(uuid,timestamptz,timestamptz,bigint) from %I',item.rolname); end loop;
end; $$;
grant execute on function public.ech_staff_future_availability_read_v2(uuid,timestamptz,timestamptz,bigint) to authenticated;
commit;
