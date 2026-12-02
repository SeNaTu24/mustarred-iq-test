import {
  authenticateClassroomRequest,
  CLASSROOM_SECURITY_HEADERS,
} from "@/app/api/classroom/auth";
import {
  getClassroomAssessmentByKey,
  getClassroomQuestionById,
} from "@/lib/classroom/questions";
import {
  ClassroomError,
  saveClassroomQuestionAnswer,
} from "@/lib/classroom/server";

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ participantId: string }> },
) {
  const { participantId } = await params;

  const auth = await authenticateClassroomRequest(participantId);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  const { participant, tokenHash } = auth.session;

  if (participant.status === "submitted" || participant.status === "marked") {
    return Response.json(
      { error: "This assessment has already been finalized and cannot accept answers." },
      { status: 409, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  if (participant.status === "expired") {
    return Response.json(
      { error: "Assessment session has expired.", isExpired: true },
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

  if (assessment.navigationMode !== "sequential_irreversible") {
    return Response.json(
      { error: "This endpoint is only valid for sequential assessments." },
      { status: 400, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: "Invalid JSON request payload." },
      { status: 400, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  const expectedIndex = body.expectedIndex;
  const questionId = typeof body.questionId === "string" ? body.questionId.trim() : "";
  const answer = typeof body.answer === "string" ? body.answer.trim() : "";

  if (
    typeof expectedIndex !== "number" ||
    !Number.isSafeInteger(expectedIndex) ||
    expectedIndex < 0 ||
    expectedIndex >= assessment.questions.length
  ) {
    return Response.json(
      { error: "Invalid expectedIndex." },
      { status: 400, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  const question = getClassroomQuestionById(questionId, assessment.questions);
  if (!question || question.type !== "multiple_choice") {
    return Response.json(
      { error: "Invalid or unsupported questionId." },
      { status: 400, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  const optionExists = question.options?.some((opt) => opt.id === answer);
  if (!optionExists) {
    return Response.json(
      { error: `Invalid option "${answer}" for question ${question.id}.` },
      { status: 400, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  try {
    const { updatedAt } = await saveClassroomQuestionAnswer({
      participantId: participant.id,
      sessionTokenHash: tokenHash,
      expectedIndex,
      questionId: question.id,
      answer,
    });

    return Response.json(
      { success: true, updatedAt, questionId: question.id, answer },
      { status: 200, headers: CLASSROOM_SECURITY_HEADERS },
    );
  } catch (err: unknown) {
    if (err instanceof ClassroomError) {
      if (err.code === "P0010") {
        return Response.json(
          { error: err.message, isQuestionExpired: true },
          { status: 410, headers: CLASSROOM_SECURITY_HEADERS },
        );
      }
      if (err.code === "P0001" || err.code === "23514") {
        return Response.json(
          { error: err.message },
          { status: 409, headers: CLASSROOM_SECURITY_HEADERS },
        );
      }
      return Response.json(
        { error: err.message },
        { status: err.statusCode, headers: CLASSROOM_SECURITY_HEADERS },
      );
    }

    console.error(
      "Classroom sequential answer save error:",
      err instanceof Error ? err.message : "Unknown error",
    );
    return Response.json(
      { error: "Could not save your answer." },
      { status: 500, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }
}
