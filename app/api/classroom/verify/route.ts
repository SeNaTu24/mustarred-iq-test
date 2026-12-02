import {
  findClassroomParticipantsByEmail,
  startOrResumeClassroomSession,
  syncClassroomQuestionState,
  ClassroomError,
} from "@/lib/classroom/server";
import {
  ACTIVE_CLASSROOM_ASSESSMENT_KEY,
  CLASSROOM_ASSESSMENTS,
  generateRandomQuestionOrder,
  getClassroomAssessmentByKey,
} from "@/lib/classroom/questions";
import {
  generateSessionToken,
  getParticipantSessionToken,
  hashSessionToken,
  setParticipantSessionToken,
} from "@/lib/classroom/session";
import { CLASSROOM_SECURITY_HEADERS } from "@/app/api/classroom/auth";

const EMAIL_REGEX = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

export async function POST(request: Request) {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: "Invalid JSON request payload." },
      { status: 400, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  const rawName =
    typeof body.fullName === "string"
      ? body.fullName
      : typeof body.name === "string"
        ? body.name
        : "";
  const rawEmail = typeof body.email === "string" ? body.email : "";

  const trimmedName = rawName.trim();
  const normalizedEmail = rawEmail.trim().toLowerCase();

  if (!trimmedName || !normalizedEmail || !EMAIL_REGEX.test(normalizedEmail)) {
    return Response.json(
      { error: "Please enter your full name and a valid email address." },
      { status: 400, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  try {
    // 1. Resolve participant across all supported assessment keys without silent prioritization
    const supportedKeys = Object.keys(CLASSROOM_ASSESSMENTS);
    const matchingParticipants = await findClassroomParticipantsByEmail(
      normalizedEmail,
      supportedKeys,
    );

    if (matchingParticipants.length > 1) {
      return Response.json(
        {
          error:
            "Multiple classroom assessment assignments were found for this email address. Please contact your assessment coordinator.",
        },
        { status: 409, headers: CLASSROOM_SECURITY_HEADERS },
      );
    }

    const existingParticipant = matchingParticipants[0] ?? null;
    const assessmentKey =
      existingParticipant?.assessment_key ?? ACTIVE_CLASSROOM_ASSESSMENT_KEY;

    const assessmentConfig =
      getClassroomAssessmentByKey(assessmentKey) ??
      getClassroomAssessmentByKey(ACTIVE_CLASSROOM_ASSESSMENT_KEY)!;
    const durationMinutes = assessmentConfig.durationMinutes;

    let rawToken: string;
    let tokenHash: string;

    let existingCookieToken: string | null = null;
    if (existingParticipant) {
      // Check if participant already has a valid session cookie on this client
      existingCookieToken = await getParticipantSessionToken(
        existingParticipant.id,
      );

      if (existingCookieToken) {
        // Resume with the existing token
        rawToken = existingCookieToken;
        tokenHash = hashSessionToken(existingCookieToken);
      } else {
        // Fresh token generation for new attempt; if the participant is already in_progress,
        // the database will enforce one-attempt policy and reject token mismatch.
        rawToken = generateSessionToken();
        tokenHash = hashSessionToken(rawToken);
      }
    } else {
      // Record does not exist: generate token so RPC handles lookup rejection consistently
      rawToken = generateSessionToken();
      tokenHash = hashSessionToken(rawToken);
    }

    const isSequential =
      assessmentConfig.navigationMode === "sequential_irreversible";
    const questionOrder = isSequential
      ? generateRandomQuestionOrder(assessmentConfig.questions)
      : null;
    const questionSeconds = isSequential
      ? (assessmentConfig.questionDurationSeconds ?? 20)
      : null;

    // 2. Invoke atomic database RPC: start or resume session
    let sessionResult;
    try {
      sessionResult = await startOrResumeClassroomSession({
        assessmentKey,
        fullName: trimmedName,
        email: normalizedEmail,
        sessionTokenHash: tokenHash,
        durationMinutes,
        questionOrder,
        questionSeconds,
      });
    } catch (startErr: unknown) {
      if (
        startErr instanceof ClassroomError &&
        startErr.code === "P0010" &&
        isSequential &&
        existingParticipant?.status === "in_progress" &&
        existingCookieToken
      ) {
        const synced = await syncClassroomQuestionState({
          participantId: existingParticipant.id,
          sessionTokenHash: tokenHash,
          totalQuestions: assessmentConfig.questions.length,
          questionSeconds: questionSeconds ?? 20,
        });

        if (synced.status === "submitted" || synced.status === "marked") {
          return Response.json(
            {
              error:
                "This assessment has already been completed. Only one attempt is permitted.",
            },
            { status: 403, headers: CLASSROOM_SECURITY_HEADERS },
          );
        }
      }
      throw startErr;
    }

    // 3. Set participant-scoped HttpOnly cookie only after successful verification
    await setParticipantSessionToken(sessionResult.participant_id, rawToken);

    // 4. Return safe session details (never expose raw token or token hash)
    return Response.json(
      {
        participantId: sessionResult.participant_id,
        fullName: sessionResult.full_name,
        startedAt: sessionResult.started_at,
        expiresAt: sessionResult.expires_at,
      },
      {
        status: 200,
        headers: CLASSROOM_SECURITY_HEADERS,
      },
    );
  } catch (err: unknown) {
    if (err instanceof ClassroomError) {
      if (err.code === "P0010") {
        return Response.json(
          { error: "This assessment session has expired and can no longer be accessed." },
          { status: 410, headers: CLASSROOM_SECURITY_HEADERS },
        );
      }

      if (err.code === "P0001") {
        if (err.message.includes("completed")) {
          return Response.json(
            { error: "This assessment has already been completed. Only one attempt is permitted." },
            { status: 403, headers: CLASSROOM_SECURITY_HEADERS },
          );
        }
        if (
          err.message.includes("another session") ||
          err.message.includes("Multiple sessions")
        ) {
          return Response.json(
            {
              error:
                "This assessment is already active in another browser session. To resume, please use the same browser and device.",
            },
            { status: 403, headers: CLASSROOM_SECURITY_HEADERS },
          );
        }
        if (err.message.includes("revoked")) {
          return Response.json(
            { error: "This assessment assignment has been revoked. Please contact your administrator." },
            { status: 403, headers: CLASSROOM_SECURITY_HEADERS },
          );
        }

        // Generic error to prevent enumeration of registered names vs emails
        return Response.json(
          { error: "We could not verify an approved assessment matching the provided name and email. Please check your details." },
          { status: 401, headers: CLASSROOM_SECURITY_HEADERS },
        );
      }

      if (err.code === "P0002") {
        // Record not found: generic message to prevent participant enumeration
        return Response.json(
          { error: "We could not verify an approved assessment matching the provided name and email. Please check your details." },
          { status: 401, headers: CLASSROOM_SECURITY_HEADERS },
        );
      }
    }

    console.error(
      "Classroom verify error:",
      err instanceof Error ? err.message : "Unknown error",
    );
    return Response.json(
      { error: "An unexpected error occurred while verifying your assessment. Please try again." },
      { status: 500, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }
}
