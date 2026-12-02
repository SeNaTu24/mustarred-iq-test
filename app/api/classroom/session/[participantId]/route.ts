import {
  authenticateClassroomRequest,
  CLASSROOM_SECURITY_HEADERS,
} from "@/app/api/classroom/auth";
import {
  expireClassroomSession,
  getClassroomSubmissionByParticipantId,
  syncClassroomQuestionState,
} from "@/lib/classroom/server";
import {
  getClassroomAssessmentByKey,
  getPublicClassroomQuestions,
  orderQuestionsByPersistedOrder,
  sanitizePublicQuestion,
} from "@/lib/classroom/questions";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ participantId: string }> },
) {
  const { participantId } = await params;

  // 1. Authenticate participant using participant-scoped cookie and stored hash
  const auth = await authenticateClassroomRequest(participantId);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  const { participant } = auth.session;
  let currentStatus = participant.status;

  // 2. Handle revoked status
  if (currentStatus === "revoked") {
    return Response.json(
      { error: "This assessment session has been revoked. Please contact your coordinator." },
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
    const questionSeconds = assessment.questionDurationSeconds ?? 20;
    const syncState = await syncClassroomQuestionState({
      participantId: participant.id,
      sessionTokenHash: auth.session.tokenHash,
      totalQuestions: assessment.questions.length,
      questionSeconds,
    });

    const submission = await getClassroomSubmissionByParticipantId(participant.id);
    const orderedQuestions = orderQuestionsByPersistedOrder(
      assessment.questions,
      syncState.question_order,
    );
    const isFinalized =
      syncState.status === "submitted" || syncState.status === "marked";
    const isExpired = syncState.status === "expired";
    const activeIndex = syncState.current_question_index;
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
        participant: {
          id: participant.id,
          fullName: participant.full_name,
          status: syncState.status,
          assessmentKey: participant.assessment_key,
          startedAt: participant.started_at,
          expiresAt: participant.expires_at,
          submittedAt: syncState.submitted_at,
        },
        serverNow: new Date().toISOString(),
        assessmentTitle: assessment.title,
        durationMinutes: assessment.durationMinutes,
        navigationMode: assessment.navigationMode,
        questionDurationSeconds: questionSeconds,
        currentQuestionIndex: activeIndex,
        totalQuestions: orderedQuestions.length,
        answeredCount,
        questionStartedAt: syncState.question_started_at,
        questionExpiresAt: syncState.question_expires_at,
        questions: activeQuestion ? [sanitizePublicQuestion(activeQuestion)] : [],
        answers: activeAnswers,
        isSubmitted: isFinalized,
        isExpired,
      },
      {
        status: 200,
        headers: CLASSROOM_SECURITY_HEADERS,
      },
    );
  }

  // 3. Handle deadline expiry for in_progress sessions (v1/v2 free-navigation mode)
  if (currentStatus === "in_progress" && participant.expires_at) {
    const isPastDeadline = Date.now() >= new Date(participant.expires_at).getTime();
    if (isPastDeadline) {
      try {
        const expiryResult = await expireClassroomSession(participant.id);
        currentStatus = expiryResult.status as typeof currentStatus;
      } catch (err: unknown) {
        console.error("Auto-expiry transition failed during session fetch:", err);
      }
    }
  }

  // 4. Fetch submission answers (if any exist)
  const submission = await getClassroomSubmissionByParticipantId(participant.id);

  // 5. Fetch sanitized public questions (answer keys and marking guides strictly omitted)
  const publicQuestions = getPublicClassroomQuestions(assessment.questions);

  const isFinalized =
    currentStatus === "submitted" || currentStatus === "marked";
  const isExpired = currentStatus === "expired";

  return Response.json(
    {
      participant: {
        id: participant.id,
        fullName: participant.full_name,
        status: currentStatus,
        assessmentKey: participant.assessment_key,
        startedAt: participant.started_at,
        expiresAt: participant.expires_at,
        submittedAt: participant.submitted_at,
      },
      serverNow: new Date().toISOString(),
      assessmentTitle: assessment.title,
      durationMinutes: assessment.durationMinutes,
      navigationMode: assessment.navigationMode,
      questions: publicQuestions,
      answers: submission?.answers ?? {},
      isSubmitted: isFinalized,
      isExpired,
    },
    {
      status: 200,
      headers: CLASSROOM_SECURITY_HEADERS,
    },
  );
}
