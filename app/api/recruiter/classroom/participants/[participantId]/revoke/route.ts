import { authenticateRecruiter } from "@/lib/assessment/server";
import {
  getClassroomParticipantById,
  revokeClassroomParticipant,
  ClassroomError,
} from "@/lib/classroom/server";
import { isValidParticipantId } from "@/lib/classroom/session";
import { getClassroomAssessmentByKey } from "@/lib/classroom/questions";

/**
 * POST: Revokes an unsubmitted Classroom participant assignment.
 * Directly calls the atomic revoke_classroom_participant RPC.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ participantId: string }> },
) {
  // 1. Authenticate recruiter session
  const auth = await authenticateRecruiter(request);
  if (auth.error) return auth.error;

  // 2. Validate participant UUID format
  const { participantId } = await params;
  if (!isValidParticipantId(participantId)) {
    return Response.json(
      { error: "Invalid participant identifier format." },
      { status: 400 },
    );
  }

  // 3. Verify participant exists and check lifecycle state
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

  if (participant.status === "revoked") {
    return Response.json(
      { error: "This participant assignment is already revoked." },
      { status: 400 },
    );
  }

  if (
    participant.status === "submitted" ||
    participant.status === "expired" ||
    participant.status === "marked"
  ) {
    return Response.json(
      {
        error: `Cannot revoke participant with status '${participant.status}'. Only unsubmitted participants ('assigned' or 'in_progress') can be revoked.`,
      },
      { status: 400 },
    );
  }

  // 4. Invoke atomic revoke_classroom_participant RPC
  try {
    const { status } = await revokeClassroomParticipant(participantId);

    return Response.json({
      status,
      participantId,
      message: `Assignment for ${participant.full_name} (${participant.email}) has been revoked successfully.`,
    });
  } catch (err: unknown) {
    if (err instanceof ClassroomError) {
      return Response.json({ error: err.message }, { status: err.statusCode });
    }

    console.error(
      "Recruiter revoke participant error:",
      err instanceof Error ? err.message : "Unknown error",
    );
    return Response.json(
      { error: "An unexpected error occurred while revoking the participant assignment." },
      { status: 500 },
    );
  }
}
