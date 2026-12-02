import "server-only";

import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import type {
  AdvanceQuestionParams,
  ClassroomParticipant,
  ClassroomParticipantWithSubmission,
  ClassroomSubmission,
  CreateClassroomParticipantParams,
  DeleteClassroomParticipantParams,
  DeleteClassroomParticipantResult,
  MarkSubmissionParams,
  MarkSubmissionResult,
  SaveAnswersParams,
  SaveQuestionAnswerParams,
  SequentialQuestionStateResult,
  StartOrResumeSessionParams,
  StartOrResumeSessionResult,
  SubmitAssessmentParams,
  SyncQuestionStateParams,
} from "./types";

/**
 * Custom error class for Classroom database and RPC exceptions.
 * Encapsulates the PostgreSQL/Supabase error code and an appropriate HTTP status code.
 */
export class ClassroomError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly statusCode: number = 400,
  ) {
    super(message);
    this.name = "ClassroomError";
  }
}

/**
 * Maps Supabase / PostgreSQL error codes to strongly-typed ClassroomError instances.
 */
export function mapPostgresErrorToClassroomError(error: {
  code?: string;
  message: string;
  details?: string;
}): ClassroomError {
  const code = error.code ?? "UNKNOWN";
  const message = error.message || "An unexpected database error occurred.";

  switch (code) {
    case "P0010":
      // Dedicated expiry SQLSTATE
      return new ClassroomError(message, "P0010", 410);
    case "P0002":
      // Record not found
      return new ClassroomError(message, "P0002", 404);
    case "P0001":
      // Business/lifecycle rule rejection (e.g. already submitted, name mismatch)
      return new ClassroomError(message, "P0001", 403);
    case "23514": // Check constraint violation
    case "22023": // Invalid parameter value
      return new ClassroomError(message, code, 400);
    case "23505": // Unique constraint violation (e.g. duplicate email assignment)
      return new ClassroomError(message, "23505", 409);
    default:
      return new ClassroomError(message, code, 500);
  }
}

// -----------------------------------------------------------------------------
// Stored Procedure Callers (RPCs)
// -----------------------------------------------------------------------------

/**
 * Invokes start_or_resume_classroom_session RPC.
 * Atomically verifies participant name + email, validates status/lifecycle,
 * enforces one-attempt policy, locks row, and sets up session.
 */
export async function startOrResumeClassroomSession(
  params: StartOrResumeSessionParams,
): Promise<StartOrResumeSessionResult> {
  const supabase = getSupabaseAdminClient();
  const { data, error } = await supabase.rpc(
    "start_or_resume_classroom_session",
    {
      p_assessment_key: params.assessmentKey,
      p_full_name: params.fullName.trim(),
      p_email: params.email.trim().toLowerCase(),
      p_session_token_hash: params.sessionTokenHash,
      p_duration_minutes: params.durationMinutes ?? 15,
      ...(params.questionOrder ? { p_question_order: params.questionOrder } : {}),
      ...(params.questionSeconds != null
        ? { p_question_seconds: params.questionSeconds }
        : {}),
    },
  );

  if (error) {
    throw mapPostgresErrorToClassroomError(error);
  }

  if (!data || !Array.isArray(data) || data.length === 0) {
    throw new ClassroomError(
      "Session start or resume returned an empty record set.",
      "P0001",
      500,
    );
  }

  return data[0] as StartOrResumeSessionResult;
}

/**
 * Invokes save_classroom_answers RPC.
 * Concurrency-safe autosave: locks participant first, takes clock timestamp,
 * validates session token and deadline, then updates submission answers.
 * Returns the confirmed updated_at timestamp.
 */
export async function saveClassroomAnswers(
  params: SaveAnswersParams,
): Promise<{ updatedAt: string }> {
  const supabase = getSupabaseAdminClient();
  const { data, error } = await supabase.rpc("save_classroom_answers", {
    p_participant_id: params.participantId,
    p_session_token_hash: params.sessionTokenHash,
    p_answers: params.answers,
  });

  if (error) {
    throw mapPostgresErrorToClassroomError(error);
  }

  return { updatedAt: data as string };
}

/**
 * Synchronizes sequential question state on load/reconnect, catching up any expired 20s windows.
 */
export async function syncClassroomQuestionState(
  params: SyncQuestionStateParams,
): Promise<SequentialQuestionStateResult> {
  const supabase = getSupabaseAdminClient();
  const { data, error } = await supabase.rpc("sync_classroom_question_state", {
    p_participant_id: params.participantId,
    p_session_token_hash: params.sessionTokenHash,
    p_total_questions: params.totalQuestions,
    p_question_seconds: params.questionSeconds,
  });

  if (error) {
    throw mapPostgresErrorToClassroomError(error);
  }

  if (!data || !Array.isArray(data) || data.length === 0) {
    throw new ClassroomError(
      "Question state sync returned an empty record set.",
      "P0001",
      500,
    );
  }

  return data[0] as SequentialQuestionStateResult;
}

/**
 * Immediately persists the active MCQ answer if within the question's 20-second deadline.
 */
export async function saveClassroomQuestionAnswer(
  params: SaveQuestionAnswerParams,
): Promise<{ updatedAt: string }> {
  const supabase = getSupabaseAdminClient();
  const { data, error } = await supabase.rpc("save_classroom_question_answer", {
    p_participant_id: params.participantId,
    p_session_token_hash: params.sessionTokenHash,
    p_expected_index: params.expectedIndex,
    p_question_id: params.questionId,
    p_answer: params.answer,
  });

  if (error) {
    throw mapPostgresErrorToClassroomError(error);
  }

  return { updatedAt: data as string };
}

/**
 * Advances forward to the next sequential question (idempotent on expectedIndex),
 * or auto-submits after the final question.
 */
export async function advanceClassroomQuestion(
  params: AdvanceQuestionParams,
): Promise<SequentialQuestionStateResult> {
  const supabase = getSupabaseAdminClient();
  const { data, error } = await supabase.rpc("advance_classroom_question", {
    p_participant_id: params.participantId,
    p_session_token_hash: params.sessionTokenHash,
    p_expected_index: params.expectedIndex,
    p_total_questions: params.totalQuestions,
    p_question_seconds: params.questionSeconds,
  });

  if (error) {
    throw mapPostgresErrorToClassroomError(error);
  }

  if (!data || !Array.isArray(data) || data.length === 0) {
    throw new ClassroomError(
      "Question advance returned an empty record set.",
      "P0001",
      500,
    );
  }

  return data[0] as SequentialQuestionStateResult;
}

/**
 * Invokes submit_classroom_assessment RPC.
 * Concurrency-safe submission: locks participant first, takes clock timestamp,
 * unconditionally validates deadline, saves optional final answers, and transitions status to 'submitted'.
 * Returns the confirmed submitted_at timestamp.
 */
export async function submitClassroomAssessment(
  params: SubmitAssessmentParams,
): Promise<{ submittedAt: string }> {
  const supabase = getSupabaseAdminClient();
  const { data, error } = await supabase.rpc("submit_classroom_assessment", {
    p_participant_id: params.participantId,
    p_session_token_hash: params.sessionTokenHash,
    p_final_answers: params.finalAnswers ?? null,
  });

  if (error) {
    throw mapPostgresErrorToClassroomError(error);
  }

  return { submittedAt: data as string };
}

/**
 * Invokes expire_classroom_session RPC.
 * Separate-expiry mechanism: locks participant first, verifies deadline has passed,
 * and transitions status to 'expired'. Handles concurrent finalizations gracefully.
 * Returns the final status string (e.g. 'expired', 'submitted', or 'marked').
 */
export async function expireClassroomSession(
  participantId: string,
): Promise<{ status: string }> {
  const supabase = getSupabaseAdminClient();
  const { data, error } = await supabase.rpc("expire_classroom_session", {
    p_participant_id: participantId,
  });

  if (error) {
    throw mapPostgresErrorToClassroomError(error);
  }

  return { status: data as string };
}

/**
 * Invokes mark_classroom_submission RPC.
 * Atomically records manual marks, validates normalized scores against boundaries,
 * computes percentage, logs evaluator ID, updates submission, and transitions participant to 'marked'.
 */
export async function markClassroomSubmission(
  params: MarkSubmissionParams,
): Promise<MarkSubmissionResult> {
  const supabase = getSupabaseAdminClient();
  const { data, error } = await supabase.rpc("mark_classroom_submission", {
    p_participant_id: params.participantId,
    p_evaluator_id: params.evaluatorId,
    p_manual_marks: params.manualMarks,
    p_total_score: params.totalScore,
    p_max_score: params.maxScore,
    p_ceo_feedback: params.ceoFeedback ?? null,
  });

  if (error) {
    throw mapPostgresErrorToClassroomError(error);
  }

  if (!data || !Array.isArray(data) || data.length === 0) {
    throw new ClassroomError(
      "Marking submission returned an empty record set.",
      "P0001",
      500,
    );
  }

  return data[0] as MarkSubmissionResult;
}

/**
 * Invokes revoke_classroom_participant RPC.
 * Transitions an unsubmitted participant ('assigned' or 'in_progress') to 'revoked'.
 * Rejects submitted, expired, or marked participants.
 */
export async function revokeClassroomParticipant(
  participantId: string,
): Promise<{ status: "revoked" }> {
  const supabase = getSupabaseAdminClient();
  const { error } = await supabase.rpc("revoke_classroom_participant", {
    p_participant_id: participantId,
  });

  if (error) {
    throw mapPostgresErrorToClassroomError(error);
  }

  return { status: "revoked" };
}

// -----------------------------------------------------------------------------
// Direct Read & Insert Queries (Permitted under service-role policy)
// -----------------------------------------------------------------------------

/**
 * Fetches a single participant by UUID.
 */
export async function getClassroomParticipantById(
  participantId: string,
): Promise<ClassroomParticipant | null> {
  const supabase = getSupabaseAdminClient();
  const { data, error } = await supabase
    .from("classroom_participants")
    .select("*")
    .eq("id", participantId)
    .maybeSingle();

  if (error) {
    throw mapPostgresErrorToClassroomError(error);
  }

  return (data as ClassroomParticipant) ?? null;
}

/**
 * Finds a participant by assessment key and normalized email.
 */
export async function findClassroomParticipantByEmail(
  assessmentKey: string,
  email: string,
): Promise<ClassroomParticipant | null> {
  const supabase = getSupabaseAdminClient();
  const { data, error } = await supabase
    .from("classroom_participants")
    .select("*")
    .eq("assessment_key", assessmentKey)
    .eq("email", email.trim().toLowerCase())
    .maybeSingle();

  if (error) {
    throw mapPostgresErrorToClassroomError(error);
  }

  return (data as ClassroomParticipant) ?? null;
}

/**
 * Finds all participant records matching a normalized email across the given assessment keys.
 */
export async function findClassroomParticipantsByEmail(
  email: string,
  assessmentKeys: string[],
): Promise<ClassroomParticipant[]> {
  if (assessmentKeys.length === 0) {
    return [];
  }

  const supabase = getSupabaseAdminClient();
  const { data, error } = await supabase
    .from("classroom_participants")
    .select("*")
    .in("assessment_key", assessmentKeys)
    .eq("email", email.trim().toLowerCase());

  if (error) {
    throw mapPostgresErrorToClassroomError(error);
  }

  return (data as ClassroomParticipant[]) ?? [];
}

/**
 * Fetches the submission record for a given participant.
 */
export async function getClassroomSubmissionByParticipantId(
  participantId: string,
): Promise<ClassroomSubmission | null> {
  const supabase = getSupabaseAdminClient();
  const { data, error } = await supabase
    .from("classroom_submissions")
    .select("*")
    .eq("participant_id", participantId)
    .maybeSingle();

  if (error) {
    throw mapPostgresErrorToClassroomError(error);
  }

  return (data as ClassroomSubmission) ?? null;
}

/**
 * Pre-populates / assigns a new classroom participant (Recruiter / CEO action).
 * Direct insert is permitted by the service_role policy; lifecycle triggers ensure
 * the participant initializes cleanly as 'assigned' without session timestamps.
 */
export async function createClassroomParticipant(
  params: CreateClassroomParticipantParams,
): Promise<ClassroomParticipant> {
  const supabase = getSupabaseAdminClient();
  const { data, error } = await supabase
    .from("classroom_participants")
    .insert({
      assessment_key: params.assessmentKey,
      full_name: params.fullName.trim(),
      email: params.email.trim().toLowerCase(),
    })
    .select()
    .single();

  if (error) {
    throw mapPostgresErrorToClassroomError(error);
  }

  return data as ClassroomParticipant;
}

/**
 * Lists participants with their submissions for the Recruiter Classroom Dashboard.
 */
export async function listClassroomParticipants(
  assessmentKey?: string,
): Promise<ClassroomParticipantWithSubmission[]> {
  const supabase = getSupabaseAdminClient();

  let participantsQuery = supabase
    .from("classroom_participants")
    .select("*")
    .order("assigned_at", { ascending: false });

  if (assessmentKey) {
    participantsQuery = participantsQuery.eq("assessment_key", assessmentKey);
  }

  const { data: participants, error: participantsError } =
    await participantsQuery;

  if (participantsError) {
    throw mapPostgresErrorToClassroomError(participantsError);
  }

  const participantRows = (participants as ClassroomParticipant[]) ?? [];
  if (participantRows.length === 0) {
    return [];
  }

  const participantIds = participantRows.map((p) => p.id);
  const { data: submissions, error: submissionsError } = await supabase
    .from("classroom_submissions")
    .select("*")
    .in("participant_id", participantIds);

  if (submissionsError) {
    throw mapPostgresErrorToClassroomError(submissionsError);
  }

  const submissionsMap = new Map<string, ClassroomSubmission>();
  for (const s of (submissions as ClassroomSubmission[]) ?? []) {
    submissionsMap.set(s.participant_id, s);
  }

  return participantRows.map((p) => ({
    ...p,
    submission: submissionsMap.get(p.id) ?? null,
  }));
}

/**
 * Permanently deletes a classroom participant (any status) and their submission
 * via the atomic delete_classroom_participant RPC after verifying confirmation email.
 */
export async function deleteClassroomParticipant(
  params: DeleteClassroomParticipantParams,
): Promise<DeleteClassroomParticipantResult> {
  const supabase = getSupabaseAdminClient();
  const { data, error } = await supabase.rpc("delete_classroom_participant", {
    p_participant_id: params.participantId,
    p_confirm_email: params.confirmEmail.trim(),
  });

  if (error) {
    throw mapPostgresErrorToClassroomError(error);
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row) {
    throw new ClassroomError(
      `Classroom participant ${params.participantId} does not exist`,
      "P0002",
      404,
    );
  }

  return row as DeleteClassroomParticipantResult;
}
