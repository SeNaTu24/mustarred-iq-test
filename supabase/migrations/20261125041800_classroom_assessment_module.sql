-- Migration: Add Mustarred Classroom Assessment module
-- Target Tables: public.classroom_participants, public.classroom_submissions
-- Dependencies: Completely isolated; zero modifications to recruitment tables.

begin;

--------------------------------------------------------------------------------
-- 1. Table: public.classroom_participants
--------------------------------------------------------------------------------

create table public.classroom_participants (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  assessment_key text not null,
  full_name text not null,
  email text not null,
  session_token_hash text,
  status text not null default 'assigned',
  assigned_at timestamptz not null default pg_catalog.now(),
  started_at timestamptz,
  expires_at timestamptz,
  submitted_at timestamptz,

  -- Assessment key non-empty
  constraint classroom_participants_assessment_key_not_blank
    check (pg_catalog.length(pg_catalog.btrim(assessment_key)) > 0),

  -- Participant name non-empty
  constraint classroom_participants_full_name_not_blank
    check (pg_catalog.length(pg_catalog.btrim(full_name)) > 0),

  -- Email syntax validation
  constraint classroom_participants_email_format
    check (email ~* '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$'),

  -- Email must be stored normalized (lowercase, trimmed)
  constraint classroom_participants_email_normalized
    check (email = pg_catalog.lower(pg_catalog.btrim(email))),

  -- SHA-256 session token hash format (64-character lowercase hexadecimal)
  constraint classroom_participants_session_token_hash_fmt
    check (session_token_hash is null or session_token_hash ~ '^[0-9a-f]{64}$'),

  -- Valid participant statuses
  constraint classroom_participants_status_check
    check (status in ('assigned', 'in_progress', 'submitted', 'expired', 'marked', 'revoked')),

  -- Comprehensive state-field consistency invariant enforced at table level
  constraint classroom_participants_state_consistency
    check (
      -- 1. ASSIGNED: Approved participant record; no session tokens or timestamps
      (
        status = 'assigned'
        and session_token_hash is null
        and started_at is null
        and expires_at is null
        and submitted_at is null
      )
      or
      -- 2. IN_PROGRESS: Active test sitting; session token and timer active, not yet submitted
      (
        status = 'in_progress'
        and session_token_hash is not null
        and started_at is not null
        and expires_at is not null
        and submitted_at is null
        and expires_at > started_at
      )
      or
      -- 3. SUBMITTED: Completed test sitting; all timestamps present; submitted within deadline
      (
        status = 'submitted'
        and session_token_hash is not null
        and started_at is not null
        and expires_at is not null
        and submitted_at is not null
        and expires_at > started_at
        and submitted_at >= started_at
        and submitted_at <= expires_at
      )
      or
      -- 4. EXPIRED: Timed out without explicit submission; submitted_at is null
      (
        status = 'expired'
        and session_token_hash is not null
        and started_at is not null
        and expires_at is not null
        and submitted_at is null
        and expires_at > started_at
      )
      or
      -- 5. MARKED: Evaluated by CEO; session timestamps preserved; submission within deadline if submitted
      (
        status = 'marked'
        and session_token_hash is not null
        and started_at is not null
        and expires_at is not null
        and expires_at > started_at
        and (submitted_at is null or (submitted_at >= started_at and submitted_at <= expires_at))
      )
      or
      -- 6. REVOKED: Cancelled participant; submitted_at must be null
      (
        status = 'revoked'
        and submitted_at is null
        and (
          -- Revoked prior to starting (no session fields)
          (session_token_hash is null and started_at is null and expires_at is null)
          or
          -- Revoked during active session (session fields preserved for audit)
          (session_token_hash is not null and started_at is not null and expires_at is not null and expires_at > started_at)
        )
      )
    ),

  -- Case-insensitive assignment uniqueness: one assignment per email per assessment
  constraint classroom_participants_unique_assignment
    unique (assessment_key, email)
);

-- Index for session cookie lookups
create unique index idx_classroom_participants_session_token
  on public.classroom_participants (session_token_hash)
  where session_token_hash is not null;

-- Case-insensitive functional index for matching email
create unique index idx_classroom_participants_unique_email
  on public.classroom_participants (assessment_key, pg_catalog.lower(pg_catalog.btrim(email)));

-- Index for recruiter dashboard queries and participant lookups
create index idx_classroom_participants_lookup
  on public.classroom_participants (assessment_key, status, email);

comment on table public.classroom_participants is
  'Approved participants assigned to classroom assessments by CEO/recruiter via name and email.';


--------------------------------------------------------------------------------
-- 2. Table: public.classroom_submissions
--------------------------------------------------------------------------------

create table public.classroom_submissions (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  participant_id uuid not null references public.classroom_participants(id) on delete restrict,
  answers jsonb not null default '{}'::jsonb,
  manual_marks jsonb not null default '{}'::jsonb,
  total_score numeric(5, 2),
  max_score numeric(5, 2),
  percentage numeric(5, 2),
  marked_by uuid references auth.users(id) on delete restrict,
  marked_at timestamptz,
  ceo_feedback text,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),

  -- Exactly one submission per participant
  constraint classroom_submissions_participant_unique
    unique (participant_id),

  -- Answers must be a JSON object ({})
  constraint classroom_submissions_answers_is_object
    check (pg_catalog.jsonb_typeof(answers) = 'object'),

  -- Manual marks must be a JSON object ({})
  constraint classroom_submissions_manual_marks_is_object
    check (pg_catalog.jsonb_typeof(manual_marks) = 'object'),

  -- Strict marking consistency: guarantees either complete unmarked state or complete marked state
  constraint classroom_submissions_marking_consistency
    check (
      -- UNMARKED STATE: All marking fields and feedback must be strictly null/empty
      (
        manual_marks = '{}'::jsonb
        and total_score is null
        and max_score is null
        and percentage is null
        and marked_by is null
        and marked_at is null
        and ceo_feedback is null
      )
      or
      -- MARKED STATE: All scores, percentage, evaluator, and timestamp must be consistent and non-null
      (
        manual_marks <> '{}'::jsonb
        and max_score is not null
        and max_score > 0
        and total_score is not null
        and total_score >= 0
        and total_score <= max_score
        and percentage is not null
        and percentage = pg_catalog.round((total_score / max_score) * 100.0, 2)
        and marked_by is not null
        and marked_at is not null
      )
    )
);

create index idx_classroom_submissions_participant
  on public.classroom_submissions (participant_id);

create index idx_classroom_submissions_marking
  on public.classroom_submissions (marked_at)
  where marked_at is not null;

comment on table public.classroom_submissions is
  'Participant assessment answers and CEO manual marking scores.';


--------------------------------------------------------------------------------
-- 3. Triggers & Validation Functions
--------------------------------------------------------------------------------

-- Trigger Function: Prohibit Routine Deletion of Assessment Records
create or replace function public.protect_classroom_records_from_deletion()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception 'Deletion of classroom assessment records is prohibited to preserve audit trail'
    using errcode = '23514';
end;
$$;

create trigger trg_classroom_participant_prevent_delete
  before delete on public.classroom_participants
  for each row
  execute function public.protect_classroom_records_from_deletion();

create trigger trg_classroom_submission_prevent_delete
  before delete on public.classroom_submissions
  for each row
  execute function public.protect_classroom_records_from_deletion();


-- Trigger Function: Enforce Participant Lifecycle, Invariants, and Immutability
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
       or new.submitted_at is not null then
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

  -- 4. Submission timestamp immutability: once established, submitted_at cannot be altered or cleared
  if old.submitted_at is not null and new.submitted_at is distinct from old.submitted_at then
    raise exception 'submitted_at is permanently immutable once established'
      using errcode = '23514';
  end if;

  -- 5. Revoked participant immutability: once revoked, all session fields are completely locked
  if old.status = 'revoked' then
    if new.session_token_hash is distinct from old.session_token_hash
       or new.started_at is distinct from old.started_at
       or new.expires_at is distinct from old.expires_at
       or new.submitted_at is distinct from old.submitted_at then
      raise exception 'Session fields for a revoked participant are permanently immutable'
        using errcode = '23514';
    end if;
  end if;

  -- 6. Marked participant immutability: once marked, all session fields are completely locked (including null submitted_at)
  if old.status = 'marked' then
    if new.session_token_hash is distinct from old.session_token_hash
       or new.started_at is distinct from old.started_at
       or new.expires_at is distinct from old.expires_at
       or new.submitted_at is distinct from old.submitted_at then
      raise exception 'All session fields for a marked participant are permanently immutable (including null submitted_at)'
        using errcode = '23514';
    end if;
  end if;

  -- 7. Enforce status-field invariants on EVERY update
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

  -- 8. Validate allowed status transitions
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

    -- Enforce requirements for transitioning to 'marked': must have a verified marked submission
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

create trigger trg_classroom_participant_lifecycle
  before insert or update on public.classroom_participants
  for each row
  execute function public.enforce_classroom_participant_lifecycle();


-- Trigger Function: Enforce Submission Integrity, Expiry, and Marking Immutability
create or replace function public.enforce_classroom_submission_integrity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_participant public.classroom_participants%ROWTYPE;
begin
  -- Retrieve linked participant record
  select *
  into v_participant
  from public.classroom_participants as cp
  where cp.id = new.participant_id;

  if not found then
    raise exception 'Cannot operate on submission: linked participant % does not exist', new.participant_id
      using errcode = 'P0002';
  end if;

  ------------------------------------------------------------------------------
  -- INSERT OPERATIONS
  ------------------------------------------------------------------------------
  if tg_op = 'INSERT' then
    -- Submissions can only be initialized for legitimately started sessions
    if v_participant.status <> 'in_progress' then
      raise exception 'Cannot create submission: participant status must be in_progress (found: %)', v_participant.status
        using errcode = '23514';
    end if;

    -- Reject submission creation if deadline has passed (Dedicated SQLSTATE P0010)
    if pg_catalog.clock_timestamp() >= v_participant.expires_at then
      raise exception 'Cannot create submission: assessment session has already expired at %', v_participant.expires_at
        using errcode = 'P0010';
    end if;

    -- All marking fields and feedback must be strictly pristine on creation
    if new.manual_marks <> '{}'::jsonb
       or new.total_score is not null
       or new.max_score is not null
       or new.percentage is not null
       or new.marked_by is not null
       or new.marked_at is not null
       or new.ceo_feedback is not null then
      raise exception 'Cannot populate marking fields or feedback upon initial submission creation'
        using errcode = '23514';
    end if;

    return new;
  end if;

  ------------------------------------------------------------------------------
  -- UPDATE OPERATIONS
  ------------------------------------------------------------------------------
  -- 1. Structural immutability
  if new.id <> old.id or new.participant_id <> old.participant_id then
    raise exception 'id and participant_id are immutable in classroom_submissions'
      using errcode = '23514';
  end if;

  -- 2. Completed marking immutability: once marked, all marking fields and feedback are permanently final
  if old.marked_at is not null or v_participant.status = 'marked' then
    if new.manual_marks is distinct from old.manual_marks
       or new.total_score is distinct from old.total_score
       or new.max_score is distinct from old.max_score
       or new.percentage is distinct from old.percentage
       or new.marked_by is distinct from old.marked_by
       or new.marked_at is distinct from old.marked_at
       or new.ceo_feedback is distinct from old.ceo_feedback then
      raise exception 'Completed marking is final and immutable for participant %', new.participant_id
        using errcode = 'P0001';
    end if;
  end if;

  -- Automatically update timestamp
  new.updated_at := pg_catalog.clock_timestamp();

  -- 3. Answer modifications: strict database-level expiry & status enforcement
  if new.answers is distinct from old.answers then
    -- Status must be in_progress
    if v_participant.status <> 'in_progress' then
      raise exception 'Answers cannot be modified: participant session is % (only in_progress can modify answers)', v_participant.status
        using errcode = '23514';
    end if;

    -- Wall-clock time must not exceed expires_at (Dedicated SQLSTATE P0010)
    if pg_catalog.clock_timestamp() >= v_participant.expires_at then
      raise exception 'Answers cannot be modified: assessment session expired at % (current time: %)',
        v_participant.expires_at, pg_catalog.clock_timestamp()
        using errcode = 'P0010';
    end if;
  end if;

  -- 4. Initial marking authorization check: applies to all 7 marking fields
  if new.manual_marks is distinct from old.manual_marks
     or new.total_score is distinct from old.total_score
     or new.max_score is distinct from old.max_score
     or new.percentage is distinct from old.percentage
     or new.marked_by is distinct from old.marked_by
     or new.marked_at is distinct from old.marked_at
     or new.ceo_feedback is distinct from old.ceo_feedback then

    -- Marking fields may ONLY be populated after completion or expiry
    if v_participant.status not in ('submitted', 'expired') then
      raise exception 'Marking fields and feedback cannot be modified while participant session is % (requires submitted or expired)', v_participant.status
        using errcode = '23514';
    end if;

    -- Answers cannot be simultaneously modified during marking
    if new.answers is distinct from old.answers then
      raise exception 'Answers cannot be altered during marking'
        using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

create trigger trg_classroom_submission_integrity
  before insert or update on public.classroom_submissions
  for each row
  execute function public.enforce_classroom_submission_integrity();


--------------------------------------------------------------------------------
-- 4. Stored Procedures: Atomic Lifecycle & Concurrency-Safe Operations
--------------------------------------------------------------------------------

-- Procedure 1: Atomic Participant Session Start or Resume (Server-Authorised Name/Email Matching)
create or replace function public.start_or_resume_classroom_session(
  p_assessment_key text,
  p_full_name text,
  p_email text,
  p_session_token_hash text,
  p_duration_minutes integer default 15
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
begin
  -- 1. Input parameter validation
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

  v_normalized_email := pg_catalog.lower(pg_catalog.btrim(p_email));
  v_normalized_name := pg_catalog.btrim(p_full_name);

  -- 2. Acquire row lock on participant matching assessment_key and normalized email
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

  -- 3. Case-insensitive name matching against approved record
  if pg_catalog.lower(pg_catalog.btrim(target_row.full_name)) <> pg_catalog.lower(v_normalized_name) then
    raise exception 'Supplied name does not match the approved participant record'
      using errcode = 'P0001';
  end if;

  -- 4. Status and lifecycle validation
  if target_row.status = 'revoked' then
    raise exception 'This participant assignment has been revoked'
      using errcode = 'P0001';
  end if;

  -- One-attempt enforcement: completed attempts cannot be restarted or resumed
  if target_row.status in ('submitted', 'marked') then
    raise exception 'Assessment has already been completed. Only one attempt is permitted.'
      using errcode = 'P0001';
  end if;

  if target_row.status = 'expired' then
    raise exception 'Assessment session has expired and cannot be resumed.'
      using errcode = 'P0010';
  end if;

  -- 5. In-Progress Resumption: Check deadline first, then verify session token match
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

  -- 6. Initial attempt start: verify no orphan submission exists
  perform 1
  from public.classroom_submissions as cs
  where cs.participant_id = target_row.id;

  if found then
    raise exception 'Inconsistent database state: submission already exists for unstarted participant %', target_row.id
      using errcode = 'P0001';
  end if;

  -- Capture fresh timestamp after lock acquisition and initialize session
  start_time := pg_catalog.clock_timestamp();
  deadline := start_time + (p_duration_minutes || ' minutes')::interval;

  update public.classroom_participants as cp
  set status = 'in_progress',
      started_at = start_time,
      expires_at = deadline,
      session_token_hash = p_session_token_hash
  where cp.id = target_row.id;

  -- Initialize candidate submission record
  insert into public.classroom_submissions (participant_id, answers)
  values (target_row.id, '{}'::jsonb);

  return query
  select target_row.id, target_row.assessment_key, target_row.full_name, target_row.email, start_time, deadline;
end;
$$;

comment on function public.start_or_resume_classroom_session(text, text, text, text, integer) is
  'Atomically starts or resumes an assessment attempt through server-authorised name and email matching with one-attempt enforcement.';


-- Procedure 2: Concurrency-Safe Autosave Answers (Locks participants first)
create or replace function public.save_classroom_answers(
  p_participant_id uuid,
  p_session_token_hash text,
  p_answers jsonb
)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_participant public.classroom_participants%ROWTYPE;
  v_now timestamptz;
begin
  -- Input validation
  if p_session_token_hash is null or p_session_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid session token hash format'
      using errcode = '22023';
  end if;

  if p_answers is null or pg_catalog.jsonb_typeof(p_answers) <> 'object' then
    raise exception 'p_answers must be a valid JSON object'
      using errcode = '22023';
  end if;

  -- Require valid _client_seq metadata (strictly 1 to 16 numeric digits)
  if not (p_answers ? '_client_seq') then
    raise exception 'p_answers must contain _client_seq metadata'
      using errcode = '22023';
  end if;

  if (p_answers->>'_client_seq') !~ '^[0-9]{1,16}$' then
    raise exception 'Invalid _client_seq format: expected non-negative integer up to 16 digits'
      using errcode = '22023';
  end if;

  -- 1. Acquire row lock on classroom_participants FIRST to serialize with submit/expiry
  select *
  into v_participant
  from public.classroom_participants as cp
  where cp.id = p_participant_id
  for update;

  if not found then
    raise exception 'Classroom participant % does not exist', p_participant_id
      using errcode = 'P0002';
  end if;

  -- 2. Capture fresh timestamp AFTER lock acquisition
  v_now := pg_catalog.clock_timestamp();

  -- 3. Validate session token authentication
  if v_participant.session_token_hash is distinct from p_session_token_hash then
    raise exception 'Invalid session token for participant %', p_participant_id
      using errcode = 'P0001';
  end if;

  -- 4. Validate status and expiry (Dedicated SQLSTATE P0010 on deadline exceed)
  if v_participant.status <> 'in_progress' then
    raise exception 'Cannot save answers: participant session is %', v_participant.status
      using errcode = '23514';
  end if;

  if v_now >= v_participant.expires_at then
    raise exception 'Cannot save answers: assessment session expired at % (current: %)', v_participant.expires_at, v_now
      using errcode = 'P0010';
  end if;

  -- 5. Concurrency protection: Ignore stale out-of-order autosaves if a newer or equal client sequence was already recorded
  if exists (
    select 1
    from public.classroom_submissions as cs
    where cs.participant_id = p_participant_id
      and cs.answers ? '_client_seq'
      and (cs.answers->>'_client_seq') ~ '^[0-9]{1,16}$'
      and (cs.answers->>'_client_seq')::bigint >= (p_answers->>'_client_seq')::bigint
  ) then
    -- Newer or equal sequence already recorded; skip overwriting and return current timestamp
    return v_now;
  end if;

  -- 6. Update answers in classroom_submissions SECOND
  update public.classroom_submissions as cs
  set answers = p_answers,
      updated_at = v_now
  where cs.participant_id = p_participant_id;

  if not found then
    raise exception 'Classroom submission for participant % does not exist', p_participant_id
      using errcode = 'P0002';
  end if;

  return v_now;
end;
$$;

comment on function public.save_classroom_answers(uuid, text, jsonb) is
  'Saves assessment answers safely by locking classroom_participants first, capturing post-lock timestamp, and preventing saves after submission or expiry.';


-- Procedure 3: Concurrency-Safe Final Submission (Separate-Expiry Approach)
create or replace function public.submit_classroom_assessment(
  p_participant_id uuid,
  p_session_token_hash text,
  p_final_answers jsonb default null
)
returns timestamptz
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_participant public.classroom_participants%ROWTYPE;
  v_now timestamptz;
begin
  -- Input validation
  if p_session_token_hash is null or p_session_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invalid session token hash format'
      using errcode = '22023';
  end if;

  if p_final_answers is null or pg_catalog.jsonb_typeof(p_final_answers) <> 'object' then
    raise exception 'p_final_answers must be a valid JSON object'
      using errcode = '22023';
  end if;

  -- Require valid _client_seq metadata (strictly 1 to 16 numeric digits)
  if not (p_final_answers ? '_client_seq') then
    raise exception 'p_final_answers must contain _client_seq metadata'
      using errcode = '22023';
  end if;

  if (p_final_answers->>'_client_seq') !~ '^[0-9]{1,16}$' then
    raise exception 'Invalid _client_seq format: expected non-negative integer up to 16 digits'
      using errcode = '22023';
  end if;

  -- 1. Acquire row lock on classroom_participants FIRST
  select *
  into v_participant
  from public.classroom_participants as cp
  where cp.id = p_participant_id
  for update;

  if not found then
    raise exception 'Classroom participant % does not exist', p_participant_id
      using errcode = 'P0002';
  end if;

  -- 2. Capture fresh timestamp AFTER lock acquisition
  v_now := pg_catalog.clock_timestamp();

  -- 3. Validate session token authentication
  if v_participant.session_token_hash is distinct from p_session_token_hash then
    raise exception 'Invalid session token for participant %', p_participant_id
      using errcode = 'P0001';
  end if;

  if v_participant.status <> 'in_progress' then
    raise exception 'Cannot submit assessment: participant session is %', v_participant.status
      using errcode = '23514';
  end if;

  -- 4. DEADLINE VALIDATION: Reject unconditionally without mutating state (Dedicated SQLSTATE P0010)
  if v_now >= v_participant.expires_at then
    raise exception 'Cannot submit assessment: session expired at % (current time: %)',
      v_participant.expires_at, v_now
      using errcode = 'P0010';
  end if;

  -- 5. Verify submission record exists (even when p_final_answers is null)
  perform 1
  from public.classroom_submissions as cs
  where cs.participant_id = p_participant_id;

  if not found then
    raise exception 'Cannot submit: submission for participant % does not exist', p_participant_id
      using errcode = 'P0002';
  end if;

  -- 6. Concurrency protection: Reject stale final submission if higher sequence was already committed
  if exists (
    select 1
    from public.classroom_submissions as cs
    where cs.participant_id = p_participant_id
      and cs.answers ? '_client_seq'
      and (cs.answers->>'_client_seq') ~ '^[0-9]{1,16}$'
      and (cs.answers->>'_client_seq')::bigint > (p_final_answers->>'_client_seq')::bigint
  ) then
    raise exception 'Cannot submit assessment: p_final_answers contains stale _client_seq'
      using errcode = '22023';
  end if;

  update public.classroom_submissions as cs
  set answers = p_final_answers,
      updated_at = v_now
  where cs.participant_id = p_participant_id;

  if not found then
    raise exception 'Classroom submission for participant % does not exist', p_participant_id
      using errcode = 'P0002';
  end if;

  -- 7. Finalize submission in classroom_participants
  update public.classroom_participants as cp
  set status = 'submitted',
      submitted_at = v_now
  where cp.id = p_participant_id;

  return v_now;
end;
$$;

comment on function public.submit_classroom_assessment(uuid, text, jsonb) is
  'Atomically locks session, captures post-lock timestamp, validates deadline unconditionally, saves optional final answers, and transitions participant to submitted status.';


-- Procedure 4: Expire Classroom Assessment Session (Graceful Handling of Concurrent Finalization)
create or replace function public.expire_classroom_session(
  p_participant_id uuid
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_participant public.classroom_participants%ROWTYPE;
begin
  -- 1. Acquire row lock on classroom_participants FIRST
  select *
  into v_participant
  from public.classroom_participants as cp
  where cp.id = p_participant_id
  for update;

  if not found then
    raise exception 'Classroom participant % does not exist', p_participant_id
      using errcode = 'P0002';
  end if;

  -- 2. Graceful concurrent handling: if already expired, submitted, or marked, return existing status cleanly
  if v_participant.status <> 'in_progress' then
    return v_participant.status;
  end if;

  if pg_catalog.clock_timestamp() < v_participant.expires_at then
    raise exception 'Assessment session has not reached expiration time (deadline: %)', v_participant.expires_at
      using errcode = '23514';
  end if;

  update public.classroom_participants as cp
  set status = 'expired'
  where cp.id = p_participant_id;

  return 'expired';
end;
$$;

comment on function public.expire_classroom_session(uuid) is
  'Explicitly transitions an in_progress session to expired status once wall-clock deadline is reached; returns current status cleanly if already finalized.';


-- Procedure 5: Atomic Submission Marking & Status Transition
create or replace function public.mark_classroom_submission(
  p_participant_id uuid,
  p_evaluator_id uuid,
  p_manual_marks jsonb,
  p_total_score numeric,
  p_max_score numeric,
  p_ceo_feedback text default null
)
returns table (
  participant_id uuid,
  status text,
  total_score numeric,
  max_score numeric,
  percentage numeric,
  marked_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_participant public.classroom_participants%ROWTYPE;
  v_total_score numeric(5, 2);
  v_max_score numeric(5, 2);
  v_percentage numeric(5, 2);
  v_marked_at timestamptz;
begin
  -- 1. Verify evaluator exists in auth.users
  perform 1
  from auth.users
  where id = p_evaluator_id;

  if not found then
    raise exception 'Evaluator % does not exist in auth.users', p_evaluator_id
      using errcode = 'P0002';
  end if;

  -- 2. Lock participant record FIRST
  select *
  into v_participant
  from public.classroom_participants as cp
  where cp.id = p_participant_id
  for update;

  if not found then
    raise exception 'Classroom participant % does not exist', p_participant_id
      using errcode = 'P0002';
  end if;

  -- 3. Prevent re-marking: marking is final for MVP
  if v_participant.status = 'marked' then
    raise exception 'Assessment for participant % has already been marked and is final', p_participant_id
      using errcode = 'P0001';
  end if;

  -- Validate current status
  if v_participant.status not in ('submitted', 'expired') then
    raise exception 'Cannot mark submission: participant status must be submitted or expired (found: %)', v_participant.status
      using errcode = 'P0001';
  end if;

  -- 4. Normalize and validate scoring boundaries to numeric(5,2)
  if p_max_score is null then
    raise exception 'max_score must not be null'
      using errcode = '23514';
  end if;

  if p_total_score is null then
    raise exception 'total_score must not be null'
      using errcode = '23514';
  end if;

  if p_total_score < 0 then
    raise exception 'total_score must not be negative'
      using errcode = '23514';
  end if;

  if p_max_score <= 0 or p_max_score > 999.99 then
    raise exception 'max_score must be greater than 0 and within numeric(5,2) range'
      using errcode = '23514';
  end if;

  v_max_score := pg_catalog.round(p_max_score, 2);
  v_total_score := pg_catalog.round(p_total_score, 2);

  if v_max_score <= 0 then
    raise exception 'max_score must be greater than 0'
      using errcode = '23514';
  end if;

  if v_total_score < 0 or v_total_score > v_max_score then
    raise exception 'total_score must be between 0 and max_score (%)', v_max_score
      using errcode = '23514';
  end if;

  if p_manual_marks is null or pg_catalog.jsonb_typeof(p_manual_marks) <> 'object' or p_manual_marks = '{}'::jsonb then
    raise exception 'manual_marks must contain marking details as a non-empty JSON object'
      using errcode = '23514';
  end if;

  -- Calculate percentage using the normalized values
  v_percentage := pg_catalog.round((v_total_score / v_max_score) * 100.0, 2);
  v_marked_at := pg_catalog.clock_timestamp();

  -- 5. Update classroom_submissions FIRST (satisfies check constraint and participant trigger validation)
  update public.classroom_submissions as cs
  set manual_marks = p_manual_marks,
      total_score = v_total_score,
      max_score = v_max_score,
      percentage = v_percentage,
      marked_by = p_evaluator_id,
      marked_at = v_marked_at,
      ceo_feedback = p_ceo_feedback,
      updated_at = v_marked_at
  where cs.participant_id = p_participant_id;

  if not found then
    raise exception 'Classroom submission for participant % does not exist', p_participant_id
      using errcode = 'P0002';
  end if;

  -- 6. Atomically transition participant status to 'marked'
  update public.classroom_participants as cp
  set status = 'marked'
  where cp.id = p_participant_id;

  return query
  select v_participant.id, 'marked'::text, v_total_score, v_max_score, v_percentage, v_marked_at;
end;
$$;

comment on function public.mark_classroom_submission(uuid, uuid, jsonb, numeric, numeric, text) is
  'Atomically records submission marks, computes percentage, records evaluator metadata, and transitions participant to marked status.';


-- Procedure 6: Revoke Classroom Participant
create or replace function public.revoke_classroom_participant(
  p_participant_id uuid
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_participant public.classroom_participants%ROWTYPE;
begin
  -- 1. Acquire row lock on classroom_participants FIRST
  select *
  into v_participant
  from public.classroom_participants as cp
  where cp.id = p_participant_id
  for update;

  if not found then
    raise exception 'Classroom participant % does not exist', p_participant_id
      using errcode = 'P0002';
  end if;

  -- 2. Reject already revoked
  if v_participant.status = 'revoked' then
    raise exception 'Participant % is already revoked', p_participant_id
      using errcode = 'P0001';
  end if;

  -- 3. Explicitly reject unsupported statuses
  if v_participant.status not in ('assigned', 'in_progress') then
    raise exception 'Cannot revoke participant % in status ''%'' (only ''assigned'' and ''in_progress'' participants can be revoked)',
      p_participant_id, v_participant.status
      using errcode = 'P0001';
  end if;

  -- 4. Update status to revoked (session fields preserved for in_progress, null for assigned)
  update public.classroom_participants as cp
  set status = 'revoked'
  where cp.id = p_participant_id;

  return 'revoked';
end;
$$;

comment on function public.revoke_classroom_participant(uuid) is
  'Revokes an unsubmitted participant record, explicitly rejecting submitted, expired, or marked participants.';


--------------------------------------------------------------------------------
-- 5. Row Level Security & Service-Role Grants
--------------------------------------------------------------------------------

alter table public.classroom_participants enable row level security;
alter table public.classroom_submissions enable row level security;

-- Revoke all direct browser/public access on tables
revoke all on table public.classroom_participants from public, anon, authenticated;
revoke all on table public.classroom_submissions from public, anon, authenticated;

-- Strictly grant read and insertion on participants (for recruiter participant pre-population)
grant select, insert on table public.classroom_participants to service_role;

-- Strictly grant read-only on submissions to service_role (writes must go through RPCs)
grant select on table public.classroom_submissions to service_role;

-- Explicitly revoke direct UPDATE and DELETE to enforce RPC locking & audit trail
revoke update, delete on table public.classroom_participants from service_role;
revoke insert, update, delete on table public.classroom_submissions from service_role;

-- Revoke public access to stored procedures
revoke all on function public.protect_classroom_records_from_deletion() from public, anon, authenticated;
revoke all on function public.enforce_classroom_participant_lifecycle() from public, anon, authenticated;
revoke all on function public.enforce_classroom_submission_integrity() from public, anon, authenticated;
revoke all on function public.start_or_resume_classroom_session(text, text, text, text, integer) from public, anon, authenticated;
revoke all on function public.save_classroom_answers(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.submit_classroom_assessment(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.expire_classroom_session(uuid) from public, anon, authenticated;
revoke all on function public.mark_classroom_submission(uuid, uuid, jsonb, numeric, numeric, text) from public, anon, authenticated;
revoke all on function public.revoke_classroom_participant(uuid) from public, anon, authenticated;

-- Grant RPC execution strictly to service_role (invoked by authenticated server routes)
grant execute on function public.start_or_resume_classroom_session(text, text, text, text, integer) to service_role;
grant execute on function public.save_classroom_answers(uuid, text, jsonb) to service_role;
grant execute on function public.submit_classroom_assessment(uuid, text, jsonb) to service_role;
grant execute on function public.expire_classroom_session(uuid) to service_role;
grant execute on function public.mark_classroom_submission(uuid, uuid, jsonb, numeric, numeric, text) to service_role;
grant execute on function public.revoke_classroom_participant(uuid) to service_role;

commit;
