import {
  authenticateClassroomRequest,
  CLASSROOM_SECURITY_HEADERS,
} from "@/app/api/classroom/auth";
import {
  expireClassroomSession,
  saveClassroomAnswers,
  ClassroomError,
} from "@/lib/classroom/server";
import {
  getClassroomAssessmentByKey,
  validateClassroomAnswersPayload,
} from "@/lib/classroom/questions";
import type { ClassroomAnswers } from "@/lib/classroom/types";

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ participantId: string }> },
) {
  const { participantId } = await params;

  // 1. Authenticate participant
  const auth = await authenticateClassroomRequest(participantId);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  const { participant, tokenHash } = auth.session;

  // 2. Validate current status
  if (participant.status === "submitted" || participant.status === "marked") {
    return Response.json(
      { error: "This assessment has already been finalized and cannot accept answers." },
      { status: 409, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  if (participant.status === "expired") {
    return Response.json(
      { error: "Assessment session has expired. Saved answers are final.", isExpired: true },
      { status: 410, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  if (participant.status === "revoked") {
    return Response.json(
      { error: "This assessment session has been revoked." },
      { status: 403, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  // 3. Parse and validate answers payload
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: "Invalid JSON request payload." },
      { status: 400, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  if (
    !body.answers ||
    typeof body.answers !== "object" ||
    Array.isArray(body.answers)
  ) {
    return Response.json(
      { error: "Payload must include an 'answers' object containing question responses." },
      { status: 400, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  const assessment = getClassroomAssessmentByKey(participant.assessment_key);
  if (!assessment) {
    return Response.json(
      { error: "Participant does not belong to a supported classroom assessment." },
      { status: 400, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  if (assessment.navigationMode === "sequential_irreversible") {
    return Response.json(
      { error: "Sequential assessments must use the sequential question endpoints." },
      { status: 400, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  // Validate answer keys against configured question IDs, enforce bounds and supported types
  const validation = validateClassroomAnswersPayload(
    body.answers,
    assessment.questions,
  );
  if (!validation.valid) {
    return Response.json(
      { error: validation.error },
      { status: 400, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  const targetAnswers = validation.sanitizedAnswers as ClassroomAnswers;

  if (
    typeof targetAnswers._client_seq !== "number" ||
    !Number.isSafeInteger(targetAnswers._client_seq) ||
    targetAnswers._client_seq < 0
  ) {
    return Response.json(
      { error: "Payload must include a valid non-negative integer _client_seq." },
      { status: 400, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  // 4. Invoke atomic save_classroom_answers RPC
  try {
    const { updatedAt } = await saveClassroomAnswers({
      participantId: participant.id,
      sessionTokenHash: tokenHash,
      answers: targetAnswers,
    });

    return Response.json(
      { success: true, updatedAt },
      { status: 200, headers: CLASSROOM_SECURITY_HEADERS },
    );
  } catch (err: unknown) {
    if (err instanceof ClassroomError && err.code === "P0010") {
      // Wall-clock deadline passed: call expireClassroomSession in a separate transaction
      try {
        await expireClassroomSession(participant.id);
      } catch (expireErr) {
        console.error("Autosave expiry finalization error:", expireErr);
      }

      return Response.json(
        {
          error: "Time is up. Assessment session has expired and answers have been locked.",
          isExpired: true,
        },
        { status: 410, headers: CLASSROOM_SECURITY_HEADERS },
      );
    }

    console.error(
      "Classroom save answers failed:",
      err instanceof Error ? err.message : "Unknown error",
    );
    return Response.json(
      { error: "Answers could not be saved. Please retry." },
      { status: 500, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }
}
