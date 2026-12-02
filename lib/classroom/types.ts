/**
 * Classroom Assessment Module Types
 *
 * Source of truth: supabase/migrations/20261125041800_classroom_assessment_module.sql
 *
 * All types correspond strictly to the schema, constraints, and RPC signatures
 * defined in the Classroom assessment migration.
 */

// Participant lifecycle status:
// assigned -> in_progress -> (submitted | expired) -> marked, or revoked
export type ClassroomParticipantStatus =
  | "assigned"
  | "in_progress"
  | "submitted"
  | "expired"
  | "marked"
  | "revoked";

/**
 * Row shape for public.classroom_participants
 */
export interface ClassroomParticipant {
  id: string;
  assessment_key: string;
  full_name: string;
  email: string;
  session_token_hash: string | null;
  status: ClassroomParticipantStatus;
  assigned_at: string;
  started_at: string | null;
  expires_at: string | null;
  submitted_at: string | null;
  question_order?: string[] | null;
  current_question_index?: number | null;
  question_started_at?: string | null;
  question_expires_at?: string | null;
}

/**
 * Answer value representation.
 * May be a string (e.g. text or option ID), number, boolean, array of strings, or nested JSON object.
 */
export type ClassroomAnswerValue =
  | string
  | number
  | boolean
  | string[]
  | Record<string, unknown>
  | null;

/**
 * Answers object stored in public.classroom_submissions.answers (JSONB object).
 * Keys are question IDs.
 */
export type ClassroomAnswers = Record<string, ClassroomAnswerValue>;

/**
 * Individual score and commentary for an assessment question or criterion.
 */
export interface ClassroomQuestionMark {
  score: number;
  maxScore: number;
  comment?: string;
}

/**
 * Manual marks object stored in public.classroom_submissions.manual_marks (JSONB object).
 * Maps question IDs to criterion mark structures or direct numeric scores.
 */
export type ClassroomManualMarks = Record<string, ClassroomQuestionMark | number>;

/**
 * Row shape for public.classroom_submissions
 */
export interface ClassroomSubmission {
  id: string;
  participant_id: string;
  answers: ClassroomAnswers;
  manual_marks: ClassroomManualMarks;
  total_score: number | null;
  max_score: number | null;
  percentage: number | null;
  marked_by: string | null;
  marked_at: string | null;
  ceo_feedback: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * Combined view for recruiter dashboard
 */
export interface ClassroomParticipantWithSubmission extends ClassroomParticipant {
  submission: ClassroomSubmission | null;
}

// -----------------------------------------------------------------------------
// RPC Input and Output Types
// -----------------------------------------------------------------------------

/**
 * Inputs for start_or_resume_classroom_session RPC
 */
export interface StartOrResumeSessionParams {
  assessmentKey: string;
  fullName: string;
  email: string;
  sessionTokenHash: string;
  durationMinutes?: number;
  questionOrder?: string[] | null;
  questionSeconds?: number | null;
}

export interface SyncQuestionStateParams {
  participantId: string;
  sessionTokenHash: string;
  totalQuestions: number;
  questionSeconds: number;
}

export interface SaveQuestionAnswerParams {
  participantId: string;
  sessionTokenHash: string;
  expectedIndex: number;
  questionId: string;
  answer: string;
}

export interface AdvanceQuestionParams {
  participantId: string;
  sessionTokenHash: string;
  expectedIndex: number;
  totalQuestions: number;
  questionSeconds: number;
}

export interface SequentialQuestionStateResult {
  status: ClassroomParticipantStatus;
  current_question_index: number;
  question_started_at: string;
  question_expires_at: string;
  submitted_at: string | null;
  question_order: string[];
}

/**
 * Row returned by start_or_resume_classroom_session RPC
 */
export interface StartOrResumeSessionResult {
  participant_id: string;
  assessment_key: string;
  full_name: string;
  email: string;
  started_at: string;
  expires_at: string;
}

/**
 * Inputs for save_classroom_answers RPC
 */
export interface SaveAnswersParams {
  participantId: string;
  sessionTokenHash: string;
  answers: ClassroomAnswers;
}

/**
 * Inputs for submit_classroom_assessment RPC
 */
export interface SubmitAssessmentParams {
  participantId: string;
  sessionTokenHash: string;
  finalAnswers?: ClassroomAnswers | null;
}

/**
 * Inputs for mark_classroom_submission RPC
 */
export interface MarkSubmissionParams {
  participantId: string;
  evaluatorId: string;
  manualMarks: ClassroomManualMarks;
  totalScore: number;
  maxScore: number;
  ceoFeedback?: string | null;
}

/**
 * Row returned by mark_classroom_submission RPC
 */
export interface MarkSubmissionResult {
  participant_id: string;
  status: "marked";
  total_score: number;
  max_score: number;
  percentage: number;
  marked_at: string;
}

/**
 * Inputs for creating a participant record (CEO/recruiter pre-population)
 */
export interface CreateClassroomParticipantParams {
  assessmentKey: string;
  fullName: string;
  email: string;
}

export interface DeleteClassroomParticipantParams {
  participantId: string;
  confirmEmail: string;
}

export interface DeleteClassroomParticipantResult {
  id: string;
  assessment_key: string;
  full_name: string;
  email: string;
  previous_status: ClassroomParticipantStatus;
}

// -----------------------------------------------------------------------------
// Question & Sanitized Session Types
// -----------------------------------------------------------------------------

export type ClassroomNavigationMode = "free" | "sequential_irreversible";

export type ClassroomQuestionType =
  | "multiple_choice"
  | "short_text"
  | "long_text"
  | "scenario";

export interface ClassroomQuestionOption {
  id: string;
  label: string;
}

/**
 * Full server-side question definition (includes confidential keys/rubrics)
 */
export interface ClassroomQuestion {
  id: string;
  section: string;
  title: string;
  prompt: string;
  type: ClassroomQuestionType;
  options?: ClassroomQuestionOption[];
  maxScore: number;
  // Confidential server-only data:
  answerKey?: string | string[];
  markingGuide?: string;
}

/**
 * Sanitized public question safe for browser delivery to participants
 */
export interface PublicClassroomQuestion {
  id: string;
  section: string;
  title: string;
  prompt: string;
  type: ClassroomQuestionType;
  options?: ClassroomQuestionOption[];
  maxScore: number;
}

/**
 * Safe assessment session payload returned to test-taker client
 */
export interface PublicClassroomSessionPayload {
  participant: {
    id: string;
    fullName: string;
    status: ClassroomParticipantStatus;
    assessmentKey: string;
    startedAt: string | null;
    expiresAt: string | null;
    submittedAt: string | null;
  };
  assessmentTitle?: string;
  durationMinutes?: number;
  navigationMode?: ClassroomNavigationMode;
  questionDurationSeconds?: number | null;
  currentQuestionIndex?: number | null;
  totalQuestions?: number;
  answeredCount?: number;
  questionStartedAt?: string | null;
  questionExpiresAt?: string | null;
  serverNow: string;
  questions: PublicClassroomQuestion[];
  answers: ClassroomAnswers;
  isSubmitted: boolean;
  isExpired: boolean;
}
