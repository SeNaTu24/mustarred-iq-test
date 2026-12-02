import {
  authenticateClassroomRequest,
  CLASSROOM_SECURITY_HEADERS,
} from "@/app/api/classroom/auth";
import {
  expireClassroomSession,
  submitClassroomAssessment,
  ClassroomError,
} from "@/lib/classroom/server";
import {
  getClassroomAssessmentByKey,
  validateClassroomAnswersPayload,
} from "@/lib/classroom/questions";
import type { ClassroomAnswers } from "@/lib/classroom/types";

export async function POST(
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

  // 2. Prevent duplicate submissions idempotently
  if (participant.status === "submitted" || participant.status === "marked") {
    return Response.json(
      {
        status: participant.status,
        submittedAt: participant.submitted_at,
        message: "Assessment has already been submitted.",
        alreadySubmitted: true,
      },
      { status: 200, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  if (participant.status === "expired") {
    return Response.json(
      {
        error: "Assessment session has expired and can no longer be submitted.",
        status: "expired",
        isExpired: true,
      },
      { status: 410, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  if (participant.status === "revoked") {
    return Response.json(
      { error: "This assessment session has been revoked." },
      { status: 403, headers: CLASSROOM_SECURITY_HEADERS },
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
      { error: "Sequential assessments submit automatically upon completion." },
      { status: 400, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  // 3. Parse and strictly validate final answers from request body
  let finalAnswers: ClassroomAnswers;
  try {
    const text = await request.text();
    if (!text.trim()) {
      return Response.json(
        { error: "Submission payload must include finalAnswers with a valid _client_seq." },
        { status: 400, headers: CLASSROOM_SECURITY_HEADERS },
      );
    }

    const parsed = JSON.parse(text) as Record<string, unknown>;
    const rawFinal = parsed.finalAnswers ?? parsed.answers;
    if (!rawFinal || typeof rawFinal !== "object" || Array.isArray(rawFinal)) {
      return Response.json(
        { error: "Submission payload must include finalAnswers object containing question responses." },
        { status: 400, headers: CLASSROOM_SECURITY_HEADERS },
      );
    }

    const validation = validateClassroomAnswersPayload(
      rawFinal,
      assessment.questions,
    );
    if (!validation.valid) {
      return Response.json(
        { error: validation.error },
        { status: 400, headers: CLASSROOM_SECURITY_HEADERS },
      );
    }

    finalAnswers = validation.sanitizedAnswers as ClassroomAnswers;

    if (
      typeof finalAnswers._client_seq !== "number" ||
      !Number.isSafeInteger(finalAnswers._client_seq) ||
      finalAnswers._client_seq < 0
    ) {
      return Response.json(
        { error: "Submission payload must include a valid non-negative integer _client_seq." },
        { status: 400, headers: CLASSROOM_SECURITY_HEADERS },
      );
    }
  } catch {
    return Response.json(
      { error: "Invalid JSON format for final answers." },
      { status: 400, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  // 4. Invoke atomic submit_classroom_assessment RPC
  try {
    const { submittedAt } = await submitClassroomAssessment({
      participantId: participant.id,
      sessionTokenHash: tokenHash,
      finalAnswers,
    });

    return Response.json(
      {
        status: "submitted",
        submittedAt,
        message: "Assessment submitted successfully.",
      },
      { status: 200, headers: CLASSROOM_SECURITY_HEADERS },
    );
  } catch (err: unknown) {
    if (err instanceof ClassroomError && err.code === "P0010") {
      // Wall-clock deadline passed: call expireClassroomSession in a separate transaction
      let finalStatus = "expired";
      try {
        const expiryResult = await expireClassroomSession(participant.id);
        finalStatus = expiryResult.status;
      } catch (expireErr) {
        console.error("Submit expiry finalization error:", expireErr);
      }

      return Response.json(
        {
          error: "Assessment deadline has passed. The submission was not accepted.",
          status: finalStatus,
          isExpired: true,
        },
        { status: 410, headers: CLASSROOM_SECURITY_HEADERS },
      );
    }

    console.error(
      "Classroom submit failed:",
      err instanceof Error ? err.message : "Unknown error",
    );
    return Response.json(
      { error: "Assessment submission could not be confirmed. Please retry." },
      { status: 500, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }
}
