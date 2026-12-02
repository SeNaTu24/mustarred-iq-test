import {
  authenticateClassroomRequest,
  CLASSROOM_SECURITY_HEADERS,
} from "@/app/api/classroom/auth";
import {
  getClassroomAssessmentByKey,
  orderQuestionsByPersistedOrder,
  sanitizePublicQuestion,
} from "@/lib/classroom/questions";
import {
  advanceClassroomQuestion,
  ClassroomError,
  getClassroomSubmissionByParticipantId,
} from "@/lib/classroom/server";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ participantId: string }> },
) {
  const { participantId } = await params;

  const auth = await authenticateClassroomRequest(participantId);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  const { participant, tokenHash } = auth.session;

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

  try {
    const questionSeconds = assessment.questionDurationSeconds ?? 20;
    const nextState = await advanceClassroomQuestion({
      participantId: participant.id,
      sessionTokenHash: tokenHash,
      expectedIndex,
      totalQuestions: assessment.questions.length,
      questionSeconds,
    });

    const submission = await getClassroomSubmissionByParticipantId(participant.id);
    const orderedQuestions = orderQuestionsByPersistedOrder(
      assessment.questions,
      nextState.question_order,
    );
    const isFinalized =
      nextState.status === "submitted" || nextState.status === "marked";
    const isExpired = nextState.status === "expired";
    const activeIndex = nextState.current_question_index;
    const activeQuestion =
      !isFinalized &&
      !isExpired &&
      activeIndex >= 0 &&
      activeIndex < orderedQuestions.length
        ? orderedQuestions[activeIndex]
        : null;

    const rawAnswers = submission?.answers ?? {};
    const answeredCount = orderedQuestions.filter((q) => {
      const val = rawAnswers[q.id];
      return typeof val === "string" && val.trim().length > 0;
    }).length;

    const activeAnswers =
      activeQuestion && rawAnswers[activeQuestion.id] !== undefined
        ? { [activeQuestion.id]: rawAnswers[activeQuestion.id] }
        : {};

    return Response.json(
      {
        status: nextState.status,
        currentQuestionIndex: activeIndex,
        totalQuestions: orderedQuestions.length,
        answeredCount,
        questionDurationSeconds: questionSeconds,
        questionStartedAt: nextState.question_started_at,
        questionExpiresAt: nextState.question_expires_at,
        submittedAt: nextState.submitted_at,
        serverNow: new Date().toISOString(),
        isSubmitted: isFinalized,
        isExpired,
        questions: activeQuestion ? [sanitizePublicQuestion(activeQuestion)] : [],
        answers: activeAnswers,
      },
      { status: 200, headers: CLASSROOM_SECURITY_HEADERS },
    );
  } catch (err: unknown) {
    if (err instanceof ClassroomError) {
      return Response.json(
        { error: err.message },
        { status: err.statusCode, headers: CLASSROOM_SECURITY_HEADERS },
      );
    }

    console.error(
      "Classroom sequential advance error:",
      err instanceof Error ? err.message : "Unknown error",
    );
    return Response.json(
      { error: "Could not advance to the next question." },
      { status: 500, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }
}
