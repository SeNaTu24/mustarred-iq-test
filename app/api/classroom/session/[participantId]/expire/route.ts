import {
  authenticateClassroomRequest,
  CLASSROOM_SECURITY_HEADERS,
} from "@/app/api/classroom/auth";
import { expireClassroomSession, ClassroomError } from "@/lib/classroom/server";
import { getClassroomAssessmentByKey } from "@/lib/classroom/questions";

export async function POST(
  _request: Request,
  { params }: { params: Promise<{ participantId: string }> },
) {
  const { participantId } = await params;

  // 1. Strictly authenticate participant before permitting expiry transition
  // Prevents arbitrary unauthenticated callers from triggering expiry on other participants
  const auth = await authenticateClassroomRequest(participantId);
  if (auth.errorResponse) {
    return auth.errorResponse;
  }

  const { participant } = auth.session;

  const assessment = getClassroomAssessmentByKey(participant.assessment_key);
  if (!assessment) {
    return Response.json(
      { error: "Participant does not belong to a supported classroom assessment." },
      { status: 400, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  if (assessment.navigationMode === "sequential_irreversible") {
    return Response.json(
      { error: "Sequential assessments use per-question synchronization rather than manual expiry." },
      { status: 400, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  // 2. If already in a terminal state, return cleanly
  if (
    participant.status === "submitted" ||
    participant.status === "marked" ||
    participant.status === "expired"
  ) {
    return Response.json(
      { status: participant.status },
      { status: 200, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  if (participant.status === "revoked") {
    return Response.json(
      { error: "This assessment session has been revoked." },
      { status: 403, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }

  // 3. Invoke separate-expiry RPC
  try {
    const { status } = await expireClassroomSession(participant.id);

    return Response.json(
      { status },
      { status: 200, headers: CLASSROOM_SECURITY_HEADERS },
    );
  } catch (err: unknown) {
    if (err instanceof ClassroomError) {
      if (err.code === "23514") {
        // Deadline has not actually elapsed yet
        return Response.json(
          { error: "Assessment session has not reached its expiration deadline yet." },
          { status: 400, headers: CLASSROOM_SECURITY_HEADERS },
        );
      }
    }

    console.error(
      "Classroom explicit expiry failed:",
      err instanceof Error ? err.message : "Unknown error",
    );
    return Response.json(
      { error: "Could not confirm session expiration." },
      { status: 500, headers: CLASSROOM_SECURITY_HEADERS },
    );
  }
}
