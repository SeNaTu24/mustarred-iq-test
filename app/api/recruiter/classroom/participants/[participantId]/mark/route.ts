import { authenticateRecruiter } from "@/lib/assessment/server";
import {
  getClassroomParticipantById,
  getClassroomSubmissionByParticipantId,
  markClassroomSubmission,
  ClassroomError,
} from "@/lib/classroom/server";
import {
  calculateClassroomMaxScore,
  getClassroomAssessmentByKey,
} from "@/lib/classroom/questions";
import { isValidParticipantId } from "@/lib/classroom/session";
import type { ClassroomManualMarks } from "@/lib/classroom/types";

/**
 * POST: Marks a submitted or expired Classroom assessment.
 * Evaluator identity is derived exclusively from the verified Supabase Auth recruiter session.
 * All item marks and total scores are strictly validated and computed server-side against the assessment rubric.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ participantId: string }> },
) {
  // 1. Authenticate recruiter session
  const auth = await authenticateRecruiter(request);
  if (auth.error) return auth.error;

  // Derive evaluator ID strictly from verified auth token
  const evaluatorId = auth.user.id;

  // 2. Validate participant UUID format
  const { participantId } = await params;
  if (!isValidParticipantId(participantId)) {
    return Response.json(
      { error: "Invalid participant identifier format." },
      { status: 400 },
    );
  }

  // 3. Verify participant exists and check assessment scope
  const participant = await getClassroomParticipantById(participantId);
  if (!participant) {
    return Response.json(
      { error: "Classroom participant record not found." },
      { status: 404 },
    );
  }

  const assessment = getClassroomAssessmentByKey(participant.assessment_key);
  if (!assessment) {
    return Response.json(
      { error: "Participant does not belong to a supported classroom assessment." },
      { status: 400 },
    );
  }

  // 4. Validate participant lifecycle state
  if (participant.status === "marked") {
    return Response.json(
      { error: "Assessment for this participant has already been marked and is final." },
      { status: 409 },
    );
  }

  if (participant.status !== "submitted" && participant.status !== "expired") {
    return Response.json(
      {
        error: `Cannot mark assessment: participant status must be 'submitted' or 'expired' (current status: '${participant.status}').`,
      },
      { status: 400 },
    );
  }

  // 5. Verify submission record exists before validating marks
  const submission = await getClassroomSubmissionByParticipantId(participant.id);
  if (!submission) {
    return Response.json(
      { error: "Classroom submission record not found for this participant." },
      { status: 404 },
    );
  }

  // 6. Parse and validate request body
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: "Invalid JSON request payload." },
      { status: 400 },
    );
  }

  // Validate manualMarks: must be a non-empty JSON object
  if (
    !body.manualMarks ||
    typeof body.manualMarks !== "object" ||
    Array.isArray(body.manualMarks) ||
    Object.keys(body.manualMarks).length === 0
  ) {
    return Response.json(
      { error: "manualMarks must be a non-empty JSON object containing item marking details." },
      { status: 400 },
    );
  }

  const rawMarks = body.manualMarks as Record<string, unknown>;
  const assessmentQuestions = assessment.questions;
  const knownQuestionsMap = new Map(assessmentQuestions.map((q) => [q.id, q]));

  // Reject any unknown question IDs in manualMarks
  for (const key of Object.keys(rawMarks)) {
    if (!knownQuestionsMap.has(key)) {
      return Response.json(
        { error: `Unknown question ID in manualMarks: "${key}".` },
        { status: 400 },
      );
    }
  }

  // Validate every required question in the configured rubric, enforce bounds, and calculate total
  let calculatedTotal = 0;
  const validatedManualMarks: ClassroomManualMarks = {};

  for (const question of assessmentQuestions) {
    if (!(question.id in rawMarks)) {
      return Response.json(
        {
          error: `Missing required mark for question ${question.id} (${question.title}).`,
        },
        { status: 400 },
      );
    }

    const rawEntry = rawMarks[question.id];
    let itemScore: number;
    let comment: string | undefined;

    if (typeof rawEntry === "number") {
      itemScore = rawEntry;
    } else if (
      typeof rawEntry === "object" &&
      rawEntry !== null &&
      !Array.isArray(rawEntry) &&
      "score" in rawEntry
    ) {
      const obj = rawEntry as { score: unknown; comment?: unknown };
      // Strictly reject non-number types (numeric strings like "2", booleans, null, etc.)
      if (typeof obj.score !== "number") {
        return Response.json(
          {
            error: `Score for question ${question.id} must be a number, not ${typeof obj.score}. Numeric strings are prohibited.`,
          },
          { status: 400 },
        );
      }
      itemScore = obj.score;
      if (typeof obj.comment === "string" && obj.comment.trim().length > 0) {
        comment = obj.comment.trim();
      }
    } else {
      return Response.json(
        {
          error: `Mark for question ${question.id} must be a numeric score or an object with a numeric 'score'.`,
        },
        { status: 400 },
      );
    }

    // Explicitly reject NaN, Infinity, -Infinity
    if (Number.isNaN(itemScore) || !Number.isFinite(itemScore)) {
      return Response.json(
        { error: `Score for question ${question.id} must be a valid finite number.` },
        { status: 400 },
      );
    }

    // Explicitly reject negative values
    if (itemScore < 0) {
      return Response.json(
        {
          error: `Score for question ${question.id} must not be negative (found: ${itemScore}).`,
        },
        { status: 400 },
      );
    }

    // Enforce question maximum
    if (itemScore > question.maxScore) {
      return Response.json(
        {
          error: `Score for question ${question.id} (${itemScore}) exceeds the maximum allowed points (${question.maxScore}).`,
        },
        { status: 400 },
      );
    }

    calculatedTotal += itemScore;
    validatedManualMarks[question.id] = {
      score: itemScore,
      maxScore: question.maxScore,
      ...(comment ? { comment } : {}),
    };
  }

  // Server derives the maximum score and total score directly from validated rubric
  const maxScore = calculateClassroomMaxScore(assessmentQuestions);
  const totalScore = Number(calculatedTotal.toFixed(2));

  // If client supplied totalScore or maxScore, reject non-number types and mismatches
  if (body.totalScore !== undefined && body.totalScore !== null) {
    if (typeof body.totalScore !== "number" || !Number.isFinite(body.totalScore)) {
      return Response.json(
        { error: "Supplied totalScore must be a finite number. Numeric strings are prohibited." },
        { status: 400 },
      );
    }
    if (Math.abs(body.totalScore - totalScore) > 0.001) {
      return Response.json(
        {
          error: `Supplied totalScore (${body.totalScore}) does not match the calculated sum of individual question marks (${totalScore}).`,
        },
        { status: 400 },
      );
    }
  }

  if (body.maxScore !== undefined && body.maxScore !== null) {
    if (typeof body.maxScore !== "number" || !Number.isFinite(body.maxScore)) {
      return Response.json(
        { error: "Supplied maxScore must be a finite number. Numeric strings are prohibited." },
        { status: 400 },
      );
    }
    if (Math.abs(body.maxScore - maxScore) > 0.001) {
      return Response.json(
        {
          error: `Supplied maxScore (${body.maxScore}) does not match the assessment rubric maximum score (${maxScore}).`,
        },
        { status: 400 },
      );
    }
  }

  const ceoFeedback =
    typeof body.ceoFeedback === "string" && body.ceoFeedback.trim().length > 0
      ? body.ceoFeedback.trim()
      : null;

  // 7. Invoke atomic mark_classroom_submission RPC
  try {
    const markResult = await markClassroomSubmission({
      participantId: participant.id,
      evaluatorId,
      manualMarks: validatedManualMarks,
      totalScore,
      maxScore,
      ceoFeedback,
    });

    return Response.json({
      success: true,
      result: {
        participantId: markResult.participant_id,
        status: markResult.status,
        totalScore: markResult.total_score,
        maxScore: markResult.max_score,
        percentage: markResult.percentage,
        markedAt: markResult.marked_at,
        markedBy: evaluatorId,
      },
    });
  } catch (err: unknown) {
    if (err instanceof ClassroomError) {
      return Response.json({ error: err.message }, { status: err.statusCode });
    }

    console.error(
      "Recruiter mark submission error:",
      err instanceof Error ? err.message : "Unknown error",
    );
    return Response.json(
      { error: "An unexpected error occurred while saving submission marks." },
      { status: 500 },
    );
  }
}
