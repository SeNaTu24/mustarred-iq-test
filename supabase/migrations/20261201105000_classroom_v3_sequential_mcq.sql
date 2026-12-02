-- Migration: Add Classroom v3 sequential 20-second MCQ support
-- Preserves all existing v1/v2 records, triggers, and recruitment tables.

begin;

--------------------------------------------------------------------------------
-- 1. Extend public.classroom_participants with nullable sequential-MCQ fields
--------------------------------------------------------------------------------

alter table public.classroom_participants
  add column if not exists question_order text[],
  add column if not exists current_question_index integer,
  add column if not exists question_started_at timestamptz,
  add column if not exists question_expires_at timestamptz;

alter table public.classroom_participants
  drop constraint if exists classroom_participants_sequential_consistency;

alter table public.classroom_participants
  add constraint classroom_participants_sequential_consistency
  check (
    -- Non-sequential assessments (v1/v2) and unstarted 'assigned' / early 'revoked' rows
    (
      question_order is null
      and current_question_index is null
      and question_started_at is null
      and question_expires_at is null
    )
    or
    -- Sequential assessments (v3) once started
    (
      question_order is not null
      and pg_catalog.cardinality(question_order) > 0
      and current_question_index is not null
      and current_question_index >= 0
      and current_question_index <= pg_catalog.cardinality(question_order)
      and question_started_at is not null
      and question_expires_at is not null
      and question_expires_at > question_started_at
    )
  );

--------------------------------------------------------------------------------
-- 2. Update lifecycle trigger to enforce question_order immutability
--------------------------------------------------------------------------------

create or replace function public.enforce_classroom_participant_lifecycle()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Normalize email on both INSERT and UPDATE
  new.email := pg_catalog.lower(pg_catalog.btrim(new.email));

  ------------------------------------------------------------------------------
  -- INSERT OPERATIONS
  ------------------------------------------------------------------------------
  if tg_op = 'INSERT' then
    if new.status <> 'assigned' then
      raise exception 'New participants must be inserted with status ''assigned'' (found: %)', new.status
        using errcode = '23514';
    end if;

    if new.session_token_hash is not null
       or new.started_at is not null
       or new.expires_at is not null
       or new.submitted_at is not null
       or new.question_order is not null
       or new.current_question_index is not null
       or new.question_started_at is not null
       or new.question_expires_at is not null then
      raise exception 'New participants cannot have an initial session token or session timestamps'
        using errcode = '23514';
    end if;

    return new;
  end if;

  ------------------------------------------------------------------------------
  -- UPDATE OPERATIONS
  ------------------------------------------------------------------------------
  -- 1. Core identity and assignment immutability
  if new.id <> old.id
     or new.assessment_key <> old.assessment_key
     or new.full_name <> old.full_name
     or new.email <> old.email
     or new.assigned_at is distinct from old.assigned_at then
    raise exception 'Core identity and assignment fields (id, assessment_key, full_name, email, assigned_at) are strictly immutable'
      using errcode = '23514';
  end if;

  -- 2. Timer immutability: started_at and expires_at cannot change once established
  if old.started_at is not null and new.started_at is distinct from old.started_at then
    raise exception 'Assessment start time is immutable once started'
      using errcode = '23514';
  end if;

  if old.expires_at is not null and new.expires_at is distinct from old.expires_at then
    raise exception 'Assessment expiry time is immutable once established'
      using errcode = '23514';
  end if;

  -- 3. Session token immutability: cannot replace an active session token
  if old.session_token_hash is not null and new.session_token_hash is distinct from old.session_token_hash then
    raise exception 'Active session token is immutable and cannot be replaced or re-bound'
      using errcode = '23514';
  end if;

  -- 4. Sequential question_order immutability once established
  if old.question_order is not null and new.question_order is distinct from old.question_order then
    raise exception 'Assigned question_order is immutable once established'
      using errcode = '23514';
  end if;

  -- 5. Submission timestamp immutability: once established, submitted_at cannot be altered or cleared
  if old.submitted_at is not null and new.submitted_at is distinct from old.submitted_at then
    raise exception 'submitted_at is permanently immutable once established'
      using errcode = '23514';
  end if;

  -- 6. Revoked participant immutability: once revoked, all session fields are completely locked
  if old.status = 'revoked' then
    if new.session_token_hash is distinct from old.session_token_hash
       or new.started_at is distinct from old.started_at
       or new.expires_at is distinct from old.expires_at
       or new.submitted_at is distinct from old.submitted_at
       or new.question_order is distinct from old.question_order
       or new.current_question_index is distinct from old.current_question_index
       or new.question_started_at is distinct from old.question_started_at
       or new.question_expires_at is distinct from old.question_expires_at then
      raise exception 'Session fields for a revoked participant are permanently immutable'
        using errcode = '23514';
    end if;
  end if;

  -- 7. Marked participant immutability: once marked, all session fields are completely locked
  if old.status = 'marked' then
    if new.session_token_hash is distinct from old.session_token_hash
       or new.started_at is distinct from old.started_at
       or new.expires_at is distinct from old.expires_at
       or new.submitted_at is distinct from old.submitted_at
       or new.question_order is distinct from old.question_order
       or new.current_question_index is distinct from old.current_question_index
       or new.question_started_at is distinct from old.question_started_at
       or new.question_expires_at is distinct from old.question_expires_at then
      raise exception 'All session fields for a marked participant are permanently immutable (including null submitted_at)'
        using errcode = '23514';
    end if;
  end if;

  -- 8. Enforce status-field invariants on EVERY update
  if new.status = 'assigned' then
    if new.session_token_hash is not null
       or new.started_at is not null
       or new.expires_at is not null
       or new.submitted_at is not null then
      raise exception 'Assigned participant cannot have session token or session timestamps'
        using errcode = '23514';
    end if;
  elsif new.status = 'in_progress' then
    if new.session_token_hash is null
       or new.started_at is null
       or new.expires_at is null then
      raise exception 'In-progress participant must have session_token_hash, started_at, and expires_at'
        using errcode = '23514';
    end if;
    if new.submitted_at is not null then
      raise exception 'In-progress participant cannot have submitted_at timestamp'
        using errcode = '23514';
    end if;
    if new.expires_at <= new.started_at then
      raise exception 'expires_at must be strictly greater than started_at'
        using errcode = '23514';
    end if;
  elsif new.status = 'submitted' then
    if new.session_token_hash is null
       or new.started_at is null
       or new.expires_at is null
       or new.submitted_at is null then
      raise exception 'Submitted participant must have session_token_hash, started_at, expires_at, and submitted_at'
        using errcode = '23514';
    end if;
    if new.submitted_at < new.started_at then
      raise exception 'submitted_at must be greater than or equal to started_at'
        using errcode = '23514';
    end if;
    if new.submitted_at > new.expires_at then
      raise exception 'submitted_at cannot be later than expires_at'
        using errcode = '23514';
    end if;
  elsif new.status = 'expired' then
    if new.session_token_hash is null
       or new.started_at is null
       or new.expires_at is null then
      raise exception 'Expired participant must have session_token_hash, started_at, and expires_at'
        using errcode = '23514';
    end if;
    if new.submitted_at is not null then
      raise exception 'Expired participant cannot have submitted_at timestamp'
        using errcode = '23514';
    end if;
  elsif new.status = 'marked' then
    if new.session_token_hash is null
       or new.started_at is null
       or new.expires_at is null then
      raise exception 'Marked participant must have session_token_hash, started_at, and expires_at'
        using errcode = '23514';
    end if;
    if old.status = 'submitted' and new.submitted_at is distinct from old.submitted_at then
      raise exception 'Marked participant from submitted attempt must retain original submitted_at'
        using errcode = '23514';
    end if;
    if old.status = 'expired' and new.submitted_at is not null then
      raise exception 'Marked participant from expired attempt must retain null submitted_at'
        using errcode = '23514';
    end if;
  elsif new.status = 'revoked' then
    if new.submitted_at is not null then
      raise exception 'Revoked participant cannot have submitted_at timestamp'
        using errcode = '23514';
    end if;
    if old.status = 'assigned' then
      if new.session_token_hash is not null
         or new.started_at is not null
         or new.expires_at is not null then
        raise exception 'Revoking an assigned participant cannot introduce session fields'
          using errcode = '23514';
      end if;
    elsif old.status = 'in_progress' then
      if new.session_token_hash is distinct from old.session_token_hash
         or new.started_at is distinct from old.started_at
         or new.expires_at is distinct from old.expires_at then
        raise exception 'Revoking an in-progress participant must preserve existing session fields'
          using errcode = '23514';
      end if;
    end if;
  end if;

  -- 9. Validate allowed status transitions
  if old.status <> new.status then
    if old.status = 'marked' then
      raise exception 'Participant status ''marked'' is final and cannot be modified'
        using errcode = 'P0001';
    end if;

    if old.status = 'revoked' then
      raise exception 'Participant status ''revoked'' is final and cannot be modified'
        using errcode = 'P0001';
    end if;

    if not (
      (old.status = 'assigned' and new.status in ('in_progress', 'revoked')) or
      (old.status = 'in_progress' and new.status in ('submitted', 'expired', 'revoked')) or
      (old.status = 'submitted' and new.status = 'marked') or
      (old.status = 'expired' and new.status = 'marked')
    ) then
      raise exception 'Invalid classroom participant lifecycle transition from % to %', old.status, new.status
        using errcode = 'P0001';
    end if;

    if new.status = 'marked' then
      perform 1
      from public.classroom_submissions as cs
      where cs.participant_id = new.id
        and cs.marked_at is not null
        and cs.marked_by is not null
        and cs.total_score is not null
        and cs.max_score is not null;

      if not found then
        raise exception 'Cannot transition participant % to marked status: submission has not been marked with valid score and evaluator metadata', new.id
          using errcode = 'P0001';
      end if;
    end if;
  end if;

  return new;
end;
$$;

--------------------------------------------------------------------------------
-- 3. Update start_or_resume_classroom_session to initialize optional sequential fields
--------------------------------------------------------------------------------

drop function if exists public.start_or_resume_classroom_session(text, text, text, text, integer);

create or replace function public.start_or_resume_classroom_session(
  p_assessment_key text,
  p_full_name text,
  p_email text,
  p_session_token_hash text,
  p_duration_minutes integer default 15,
  p_question_order text[] default null,
  p_question_seconds integer default null
)
returns table (
  participant_id uuid,
  assessment_key text,
  full_name text,
  email text,
  started_at timestamptz,
  expires_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_row public.classroom_participants%ROWTYPE;
  v_normalized_email text;
  v_normalized_name text;
  start_time timestamptz;
  deadline timestamptz;
  q_deadline timestamptz;
begin
  if p_assessment_key is null or pg_catalog.length(pg_catalog.btrim(p_assessment_key)) = 0 then
    raise exception 'Invalid assessment key'
      using errcode = '22023';
  end if;

  if p_full_name is null or pg_catalog.length(pg_catalog.btrim(p_full_name)) = 0 then
    raise exception 'Invalid participant name'
      using errcode = '22023';
  end if;

  if p_email is null or p_email !~* '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$' then
    raise exception 'Invalid participant email'
      using errcode = '22023';
  end if;

  if p_session_token_hash is null or p_session_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid session token hash format'
      using errcode = '22023';
  end if;

  if p_duration_minutes is null or p_duration_minutes < 1 or p_duration_minutes > 1440 then
    raise exception 'assessment_duration_minutes must be between 1 and 1440 (found: %)', p_duration_minutes
      using errcode = '22023';
  end if;

  if (p_question_order is null) <> (p_question_seconds is null) then
    raise exception 'p_question_order and p_question_seconds must both be provided or both be null'
      using errcode = '22023';
  end if;

  if p_question_order is not null then
    if pg_catalog.cardinality(p_question_order) < 1 or p_question_seconds < 1 or p_question_seconds > 3600 then
      raise exception 'Invalid sequential question configuration'
        using errcode = '22023';
    end if;
  end if;

  v_normalized_email := pg_catalog.lower(pg_catalog.btrim(p_email));
  v_normalized_name := pg_catalog.btrim(p_full_name);

  select *
  into target_row
  from public.classroom_participants as cp
  where cp.assessment_key = p_assessment_key
    and cp.email = v_normalized_email
  for update;

  if not found then
    raise exception 'Participant record not found for this assessment'
      using errcode = 'P0002';
  end if;

  if pg_catalog.lower(pg_catalog.btrim(target_row.full_name)) <> pg_catalog.lower(v_normalized_name) then
    raise exception 'Supplied name does not match the approved participant record'
      using errcode = 'P0001';
  end if;

  if target_row.status = 'revoked' then
    raise exception 'This participant assignment has been revoked'
      using errcode = 'P0001';
  end if;

  if target_row.status in ('submitted', 'marked') then
    raise exception 'Assessment has already been completed. Only one attempt is permitted.'
      using errcode = 'P0001';
  end if;

  if target_row.status = 'expired' then
    raise exception 'Assessment session has expired and cannot be resumed.'
      using errcode = 'P0010';
  end if;

  if target_row.status = 'in_progress' then
    if pg_catalog.clock_timestamp() >= target_row.expires_at then
      raise exception 'Cannot resume assessment: session expired at %', target_row.expires_at
        using errcode = 'P0010';
    end if;

    if target_row.session_token_hash = p_session_token_hash then
      return query
      select target_row.id, target_row.assessment_key, target_row.full_name, target_row.email, target_row.started_at, target_row.expires_at;
      return;
    else
      raise exception 'This assessment has already been started in another session. Multiple sessions are prohibited.'
        using errcode = 'P0001';
    end if;
  end if;

  if target_row.status <> 'assigned' then
    raise exception 'Participant assignment is not in an assignable state (current status: %)', target_row.status
      using errcode = 'P0001';
  end if;

  perform 1
  from public.classroom_submissions as cs
  where cs.participant_id = target_row.id;

  if found then
    raise exception 'Inconsistent database state: submission already exists for unstarted participant %', target_row.id
      using errcode = 'P0001';
  end if;

  start_time := pg_catalog.clock_timestamp();
  deadline := start_time + (p_duration_minutes || ' minutes')::interval;
  if p_question_order is not null then
    q_deadline := start_time + (p_question_seconds || ' seconds')::interval;
  else
    q_deadline := null;
  end if;

  update public.classroom_participants as cp
  set status = 'in_progress',
      started_at = start_time,
      expires_at = deadline,
      session_token_hash = p_session_token_hash,
      question_order = p_question_order,
      current_question_index = case when p_question_order is not null then 0 else null end,
      question_started_at = case when p_question_order is not null then start_time else null end,
      question_expires_at = q_deadline
  where cp.id = target_row.id;

  insert into public.classroom_submissions (participant_id, answers)
  values (target_row.id, '{}'::jsonb);

  return query
  select target_row.id, target_row.assessment_key, target_row.full_name, target_row.email, start_time, deadline;
end;
$$;

--------------------------------------------------------------------------------
-- 4. RPC: sync_classroom_question_state (Catch up expired 20s windows safely)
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
      v_sub_at := pg_catalog.least(v_now, v_participant.expires_at);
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
-- 5. RPC: save_classroom_question_answer (Immediate single-key write, 0s grace)
--------------------------------------------------------------------------------

create or replace function public.save_classroom_question_answer(
  p_participant_id uuid,
  p_session_token_hash text,
  p_expected_index integer,
  p_question_id text,
  p_answer text
)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_participant public.classroom_participants%ROWTYPE;
  v_now timestamptz;
  v_active_question_id text;
begin
  if p_session_token_hash is null or p_session_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid session token hash format'
      using errcode = '22023';
  end if;

  if p_expected_index is null or p_expected_index < 0 or p_question_id is null or pg_catalog.length(pg_catalog.btrim(p_question_id)) = 0 then
    raise exception 'Invalid question identifier or index'
      using errcode = '22023';
  end if;

  if p_answer is null or pg_catalog.length(pg_catalog.btrim(p_answer)) = 0 then
    raise exception 'Answer value must not be blank'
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

  if v_participant.status <> 'in_progress' then
    raise exception 'Cannot save answer: participant session is %', v_participant.status
      using errcode = '23514';
  end if;

  if v_participant.question_order is null or v_participant.current_question_index is null then
    raise exception 'Participant % is not configured for sequential questions', p_participant_id
      using errcode = '23514';
  end if;

  if v_now >= v_participant.expires_at then
    raise exception 'Cannot save answer: assessment session expired at %', v_participant.expires_at
      using errcode = 'P0010';
  end if;

  if v_participant.current_question_index <> p_expected_index then
    raise exception 'Question % is locked and cannot be modified', p_question_id
      using errcode = 'P0001';
  end if;

  v_active_question_id := v_participant.question_order[v_participant.current_question_index + 1];
  if v_active_question_id is distinct from p_question_id then
    raise exception 'Question % does not match the active question', p_question_id
      using errcode = 'P0001';
  end if;

  -- Strictly zero-second grace: PostgreSQL deadline is authoritative
  if v_now >= v_participant.question_expires_at then
    raise exception 'Question time has expired at %', v_participant.question_expires_at
      using errcode = 'P0010';
  end if;

  update public.classroom_submissions as cs
  set answers = pg_catalog.jsonb_set(cs.answers, array[p_question_id], pg_catalog.to_jsonb(p_answer), true),
      updated_at = v_now
  where cs.participant_id = p_participant_id;

  if not found then
    raise exception 'Classroom submission for participant % does not exist', p_participant_id
      using errcode = 'P0002';
  end if;

  return v_now;
end;
$$;

--------------------------------------------------------------------------------
-- 6. RPC: advance_classroom_question (Forward-only advance & Q10 auto-submit)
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
      v_sub_at := pg_catalog.least(v_now, v_participant.expires_at);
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
    v_sub_at := pg_catalog.least(v_now, v_participant.expires_at);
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
-- 7. Permissions & Grants
--------------------------------------------------------------------------------

revoke all on function public.start_or_resume_classroom_session(text, text, text, text, integer, text[], integer) from public, anon, authenticated;
revoke all on function public.sync_classroom_question_state(uuid, text, integer, integer) from public, anon, authenticated;
revoke all on function public.save_classroom_question_answer(uuid, text, integer, text, text) from public, anon, authenticated;
revoke all on function public.advance_classroom_question(uuid, text, integer, integer, integer) from public, anon, authenticated;

grant execute on function public.start_or_resume_classroom_session(text, text, text, text, integer, text[], integer) to service_role;
grant execute on function public.sync_classroom_question_state(uuid, text, integer, integer) to service_role;
grant execute on function public.save_classroom_question_answer(uuid, text, integer, text, text) to service_role;
grant execute on function public.advance_classroom_question(uuid, text, integer, integer, integer) to service_role;

commit;
