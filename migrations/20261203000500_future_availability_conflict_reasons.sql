-- Read-only conflict reasons for managers; preserve booked visits on later window changes.
-- Also permit status progression of an already committed visit without a fresh
-- dispatch check. New/reassigned visits and changed times still validate windows.
begin;
create or replace function public.ech_staff_future_availability_read(p_staff uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare actor public.ech_memberships; target public.ech_memberships; manager boolean;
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
  if not exists (select 1 from public.ech_staff_profiles where staff_id=p_staff) then return null; end if;
  return (select jsonb_build_object(
    'version',coalesce(a.version,0),'employmentType',coalesce(a.employment_type,'unclassified'),
    'windows',coalesce((select jsonb_agg(jsonb_build_object('start',w.starts_at,'end',w.ends_at,'kind',w.kind)
      order by w.starts_at) from public.ech_staff_future_availability_windows w where w.staff_id=p_staff),'[]'::jsonb),
    'conflicts',case when manager then coalesce((
      select jsonb_agg(jsonb_build_object('visitId',v.id,'status',v.status,'start',v.starts_at,'end',v.ends_at,
        'reason',case when exists (select 1 from public.ech_staff_future_availability_windows unavailable
          where unavailable.staff_id=p_staff and unavailable.kind='unavailable'
            and unavailable.starts_at<v.ends_at and unavailable.ends_at>v.starts_at)
          then 'unavailable_overlap' else 'missing_available_coverage' end)
        order by v.starts_at,v.id)
      from public.ech_schedule_visits v join public.ech_schedule_workers worker on worker.id=v.worker_id
      where worker.user_id=p_staff and v.status in ('Assigned','Confirmed','In progress')
        and (exists (select 1 from public.ech_staff_future_availability_windows unavailable
          where unavailable.staff_id=p_staff and unavailable.kind='unavailable'
            and unavailable.starts_at<v.ends_at and unavailable.ends_at>v.starts_at)
          or (a.employment_type='casual' and not exists (
            select 1 from public.ech_staff_future_availability_windows available
            where available.staff_id=p_staff and available.kind='available'
              and available.starts_at<=v.starts_at and available.ends_at>=v.ends_at)))
    ),'[]'::jsonb) else null end)
    from (select 1) seed left join public.ech_staff_future_availability a on a.staff_id=p_staff);
end;
$$;
create or replace function public.ech_schedule_check_future_availability() returns trigger
language plpgsql volatile set search_path='' as $$
declare kind text;
begin
  if new.worker_id is null or new.status in ('Open','Cancelled','Completed') then return null; end if;
  -- Progressing the same booked visit (Confirmed -> In progress) is not
  -- dispatch. Keep its worker and times even if availability later changes.
  -- A same-worker reoffer is fresh dispatch only when its offer was replaced
  -- within this transaction, not because an old replaced row happens to exist.
  if tg_op='UPDATE' and new.worker_id is not distinct from old.worker_id
    and new.starts_at=old.starts_at and new.ends_at=old.ends_at
    and not (old.status='Assigned' and new.status='Confirmed')
    and not (new.status='Assigned' and old.status<>'Assigned')
    and not (new.status='Assigned' and old.status='Assigned'
      and new.revision is distinct from old.revision
      and exists (select 1 from public.ech_schedule_visit_offers offer
        where offer.visit_id=new.id and offer.worker_id=new.worker_id
          and offer.status='replaced' and offer.resolved_at>=transaction_timestamp()))
    then return null; end if;
  select a.employment_type into kind from public.ech_schedule_workers w
    join public.ech_staff_future_availability a on a.staff_id=w.user_id where w.id=new.worker_id;
  if exists (select 1 from public.ech_schedule_workers worker
    join public.ech_staff_future_availability_windows win on win.staff_id=worker.user_id
    where worker.id=new.worker_id and win.kind='unavailable'
      and win.starts_at<new.ends_at and win.ends_at>new.starts_at) then
    raise sqlstate 'PT409' using message='Visit conflicts with future unavailability';
  end if;
  if kind='casual' and not exists (select 1 from public.ech_schedule_workers worker
    join public.ech_staff_future_availability_windows win on win.staff_id=worker.user_id
    where worker.id=new.worker_id and win.kind='available'
      and win.starts_at<=new.starts_at and win.ends_at>=new.ends_at) then
    raise sqlstate 'PT409' using message='Casual staff needs an available future window';
  end if;
  return null;
end;
$$;
-- Keep the prior migration's exact role grants and execution boundaries.
revoke all on function public.ech_staff_future_availability_read(uuid),
  public.ech_schedule_check_future_availability() from public,anon,service_role;
revoke all on function public.ech_schedule_check_future_availability() from authenticated;
grant execute on function public.ech_staff_future_availability_read(uuid) to authenticated;
commit;
