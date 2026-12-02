-- Fix PostgreSQL LEAST() expression qualification in v3 sequential MCQ RPCs.
-- LEAST(...) is a built-in SQL parser expression in PostgreSQL, not a function in pg_catalog.

begin;

--------------------------------------------------------------------------------
-- 1. RPC: sync_classroom_question_state
--------------------------------------------------------------------------------

create or replace function public.sync_classroom_question_state(
  p_participant_id uuid,
  p_session_token_hash text,
  p_total_questions integer,
  p_question_seconds integer
)
returns table (
  status text,
  current_question_index integer,
  question_started_at timestamptz,
  question_expires_at timestamptz,
  submitted_at timestamptz,
  question_order text[]
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_participant public.classroom_participants%ROWTYPE;
  v_now timestamptz;
  v_steps integer;
  v_new_index integer;
  v_new_started timestamptz;
  v_new_expires timestamptz;
  v_sub_at timestamptz;
begin
  if p_session_token_hash is null or p_session_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid session token hash format'
      using errcode = '22023';
  end if;

  if p_total_questions is null or p_total_questions < 1 or p_question_seconds is null or p_question_seconds < 1 then
    raise exception 'Invalid sequential question configuration'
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

  v_now := pg_catalog.clock_timestamp();

  if v_participant.session_token_hash is distinct from p_session_token_hash then
    raise exception 'Invalid session token for participant %', p_participant_id
      using errcode = 'P0001';
  end if;

  if v_participant.question_order is null or v_participant.current_question_index is null then
    raise exception 'Participant % is not configured for sequential questions', p_participant_id
      using errcode = '23514';
  end if;

  if v_participant.status = 'in_progress' and v_now >= v_participant.question_expires_at then
    v_steps := 1 + pg_catalog.floor(
      extract(epoch from (v_now - v_participant.question_expires_at)) / p_question_seconds
    )::integer;
    v_new_index := v_participant.current_question_index + v_steps;

    if v_new_index >= p_total_questions then
      v_sub_at := LEAST(v_now, v_participant.expires_at);
      update public.classroom_participants as cp
      set status = 'submitted',
          submitted_at = v_sub_at,
          current_question_index = p_total_questions
      where cp.id = p_participant_id
      returning cp.* into v_participant;
    else
      v_new_started := v_participant.question_expires_at
        + (((v_steps - 1) * p_question_seconds) || ' seconds')::interval;
      v_new_expires := v_new_started + (p_question_seconds || ' seconds')::interval;

      update public.classroom_participants as cp
      set current_question_index = v_new_index,
          question_started_at = v_new_started,
          question_expires_at = v_new_expires
      where cp.id = p_participant_id
      returning cp.* into v_participant;
    end if;
  end if;

  return query
  select
    v_participant.status,
    v_participant.current_question_index,
    v_participant.question_started_at,
    v_participant.question_expires_at,
    v_participant.submitted_at,
    v_participant.question_order;
end;
$$;

--------------------------------------------------------------------------------
-- 2. RPC: advance_classroom_question
--------------------------------------------------------------------------------

create or replace function public.advance_classroom_question(
  p_participant_id uuid,
  p_session_token_hash text,
  p_expected_index integer,
  p_total_questions integer,
  p_question_seconds integer
)
returns table (
  status text,
  current_question_index integer,
  question_started_at timestamptz,
  question_expires_at timestamptz,
  submitted_at timestamptz,
  question_order text[]
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_participant public.classroom_participants%ROWTYPE;
  v_now timestamptz;
  v_steps integer;
  v_new_index integer;
  v_new_started timestamptz;
  v_new_expires timestamptz;
  v_sub_at timestamptz;
begin
  if p_session_token_hash is null or p_session_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid session token hash format'
      using errcode = '22023';
  end if;

  if p_expected_index is null or p_expected_index < 0 or p_total_questions is null or p_total_questions < 1 or p_question_seconds is null or p_question_seconds < 1 then
    raise exception 'Invalid sequential question advance parameters'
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

  v_now := pg_catalog.clock_timestamp();

  if v_participant.session_token_hash is distinct from p_session_token_hash then
    raise exception 'Invalid session token for participant %', p_participant_id
      using errcode = 'P0001';
  end if;

  if v_participant.question_order is null or v_participant.current_question_index is null then
    raise exception 'Participant % is not configured for sequential questions', p_participant_id
      using errcode = '23514';
  end if;

  -- Idempotent return if already finalized
  if v_participant.status <> 'in_progress' then
    return query
    select
      v_participant.status,
      v_participant.current_question_index,
      v_participant.question_started_at,
      v_participant.question_expires_at,
      v_participant.submitted_at,
      v_participant.question_order;
    return;
  end if;

  -- If current question already expired, catch up elapsed windows without losing saved answers
  if v_now >= v_participant.question_expires_at then
    v_steps := 1 + pg_catalog.floor(
      extract(epoch from (v_now - v_participant.question_expires_at)) / p_question_seconds
    )::integer;
    v_new_index := v_participant.current_question_index + v_steps;

    if v_new_index >= p_total_questions then
      v_sub_at := LEAST(v_now, v_participant.expires_at);
      update public.classroom_participants as cp
      set status = 'submitted',
          submitted_at = v_sub_at,
          current_question_index = p_total_questions
      where cp.id = p_participant_id
      returning cp.* into v_participant;
    else
      v_new_started := v_participant.question_expires_at
        + (((v_steps - 1) * p_question_seconds) || ' seconds')::interval;
      v_new_expires := v_new_started + (p_question_seconds || ' seconds')::interval;

      update public.classroom_participants as cp
      set current_question_index = v_new_index,
          question_started_at = v_new_started,
          question_expires_at = v_new_expires
      where cp.id = p_participant_id
      returning cp.* into v_participant;
    end if;

    return query
    select
      v_participant.status,
      v_participant.current_question_index,
      v_participant.question_started_at,
      v_participant.question_expires_at,
      v_participant.submitted_at,
      v_participant.question_order;
    return;
  end if;

  -- Idempotent guard against duplicate advance calls for the same question index
  if v_participant.current_question_index <> p_expected_index then
    return query
    select
      v_participant.status,
      v_participant.current_question_index,
      v_participant.question_started_at,
      v_participant.question_expires_at,
      v_participant.submitted_at,
      v_participant.question_order;
    return;
  end if;

  -- Normal forward advance within active 20s window
  v_new_index := v_participant.current_question_index + 1;
  if v_new_index >= p_total_questions then
    v_sub_at := LEAST(v_now, v_participant.expires_at);
    update public.classroom_participants as cp
    set status = 'submitted',
        submitted_at = v_sub_at,
        current_question_index = p_total_questions
    where cp.id = p_participant_id
    returning cp.* into v_participant;
  else
    v_new_started := v_now;
    v_new_expires := v_now + (p_question_seconds || ' seconds')::interval;

    update public.classroom_participants as cp
    set current_question_index = v_new_index,
        question_started_at = v_new_started,
        question_expires_at = v_new_expires
    where cp.id = p_participant_id
    returning cp.* into v_participant;
  end if;

  return query
  select
    v_participant.status,
    v_participant.current_question_index,
    v_participant.question_started_at,
    v_participant.question_expires_at,
    v_participant.submitted_at,
    v_participant.question_order;
end;
$$;

--------------------------------------------------------------------------------
-- 3. Permissions & Grants
--------------------------------------------------------------------------------

revoke all on function public.sync_classroom_question_state(uuid, text, integer, integer) from public, anon, authenticated;
revoke all on function public.advance_classroom_question(uuid, text, integer, integer, integer) from public, anon, authenticated;

grant execute on function public.sync_classroom_question_state(uuid, text, integer, integer) to service_role;
grant execute on function public.advance_classroom_question(uuid, text, integer, integer, integer) to service_role;

commit;
