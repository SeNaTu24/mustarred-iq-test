-- Enable permanent recruiter-authorized deletion of Classroom participants
-- and their associated submissions while keeping direct table deletes blocked.

begin;

--------------------------------------------------------------------------------
-- 1. Controlled deletion-trigger bypass
--------------------------------------------------------------------------------

create or replace function public.protect_classroom_records_from_deletion()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE'
     and pg_catalog.current_setting('classroom.allow_participant_delete', true) = 'on' then
    return old;
  end if;

  raise exception 'Deletion of classroom assessment records is prohibited to preserve audit trail'
    using errcode = '23514';
end;
$$;

--------------------------------------------------------------------------------
-- 2. Dedicated atomic deletion RPC
--------------------------------------------------------------------------------

create or replace function public.delete_classroom_participant(
  p_participant_id uuid,
  p_confirm_email text
)
returns table (
  id uuid,
  assessment_key text,
  full_name text,
  email text,
  previous_status text
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_participant public.classroom_participants%ROWTYPE;
  v_normalized_confirm text;
begin
  if p_participant_id is null then
    raise exception 'Participant ID is required'
      using errcode = '22023';
  end if;

  if p_confirm_email is null or pg_catalog.length(pg_catalog.btrim(p_confirm_email)) = 0 then
    raise exception 'Confirmation email is required'
      using errcode = '22023';
  end if;

  select *
  into v_participant
  from public.classroom_participants as cp
  where cp.id = p_participant_id
  for update;

  if not found then
    raise exception 'Classroom participant % does not exist', p_participant_id
      using errcode = 'P0002';
  end if;

  v_normalized_confirm := pg_catalog.lower(pg_catalog.btrim(p_confirm_email));
  if v_normalized_confirm is distinct from pg_catalog.lower(pg_catalog.btrim(v_participant.email)) then
    raise exception 'Confirmation email does not match participant email'
      using errcode = '22023';
  end if;

  -- Transaction-local bypass scoped strictly to this transaction (is_local = true)
  perform pg_catalog.set_config('classroom.allow_participant_delete', 'on', true);

  -- Delete child submission first (respects ON DELETE RESTRICT), then parent participant
  delete from public.classroom_submissions as cs
  where cs.participant_id = p_participant_id;

  delete from public.classroom_participants as cp
  where cp.id = p_participant_id;

  perform pg_catalog.set_config('classroom.allow_participant_delete', 'off', true);

  return query
  select
    v_participant.id,
    v_participant.assessment_key,
    v_participant.full_name,
    v_participant.email,
    v_participant.status;
end;
$$;

comment on function public.delete_classroom_participant(uuid, text) is
  'Permanently deletes a classroom participant (any status) and their submission after verifying confirmation email.';

--------------------------------------------------------------------------------
-- 3. Permissions & Grants
--------------------------------------------------------------------------------

revoke delete on table public.classroom_participants from public, anon, authenticated, service_role;
revoke delete on table public.classroom_submissions from public, anon, authenticated, service_role;

revoke all on function public.protect_classroom_records_from_deletion() from public, anon, authenticated;
revoke all on function public.delete_classroom_participant(uuid, text) from public, anon, authenticated;
grant execute on function public.delete_classroom_participant(uuid, text) to service_role;

commit;
