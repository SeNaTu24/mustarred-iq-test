import { authenticateRecruiter } from "@/lib/assessment/server";
import {
  ClassroomError,
  deleteClassroomParticipant,
  getClassroomParticipantById,
  getClassroomSubmissionByParticipantId,
} from "@/lib/classroom/server";
import {
  getClassroomAssessmentByKey,
  orderQuestionsByPersistedOrder,
} from "@/lib/classroom/questions";
import { isValidParticipantId } from "@/lib/classroom/session";

/**
 * GET: Retrieves complete participant details, submission responses, and full
 * assessment questions (with confidential marking guidance and keys) for recruiter review.
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ participantId: string }> },
) {
  const auth = await authenticateRecruiter(request);
  if (auth.error) return auth.error;

  const { participantId } = await params;
  if (!isValidParticipantId(participantId)) {
    return Response.json(
      { error: "Invalid participant identifier format." },
      { status: 400 },
    );
  }

  try {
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

    const submission = await getClassroomSubmissionByParticipantId(participantId);

    // Full server-side questions with answer keys and marking guidance
    // are strictly permitted for authenticated recruiters.
    const questions = orderQuestionsByPersistedOrder(
      assessment.questions,
      participant.question_order,
    );

    return Response.json({
      participant: {
        id: participant.id,
        assessmentKey: participant.assessment_key,
        fullName: participant.full_name,
        email: participant.email,
        status: participant.status,
        assignedAt: participant.assigned_at,
        startedAt: participant.started_at,
        expiresAt: participant.expires_at,
        submittedAt: participant.submitted_at,
      },
      submission: submission
        ? {
            id: submission.id,
            answers: submission.answers,
            manualMarks: submission.manual_marks,
            totalScore: submission.total_score,
            maxScore: submission.max_score,
            percentage: submission.percentage,
            markedBy: submission.marked_by,
            markedAt: submission.marked_at,
            ceoFeedback: submission.ceo_feedback,
            createdAt: submission.created_at,
            updatedAt: submission.updated_at,
          }
        : null,
      questions,
    });
  } catch (err: unknown) {
    console.error(
      "Recruiter get participant detail error:",
      err instanceof Error ? err.message : "Unknown error",
    );
    return Response.json(
      { error: "Failed to retrieve participant assessment details." },
      { status: 500 },
    );
  }
}

/**
 * DELETE: Permanently deletes a Classroom participant (any status) and all associated
 * submission/answer/marking data after verifying typed email confirmation.
 */
export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ participantId: string }> },
) {
  const auth = await authenticateRecruiter(request);
  if (auth.error) return auth.error;

  const { participantId } = await params;
  if (!isValidParticipantId(participantId)) {
    return Response.json(
      { error: "Invalid participant identifier format." },
      { status: 400 },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: "Invalid JSON request payload. Confirmation email is required." },
      { status: 400 },
    );
  }

  const confirmEmail =
    typeof body.confirmEmail === "string" ? body.confirmEmail.trim() : "";
  if (!confirmEmail) {
    return Response.json(
      { error: "Please enter the participant's email address to confirm deletion." },
      { status: 400 },
    );
  }

  try {
    const deleted = await deleteClassroomParticipant({
      participantId,
      confirmEmail,
    });

    return Response.json({
      deletedParticipant: {
        id: deleted.id,
        assessmentKey: deleted.assessment_key,
        fullName: deleted.full_name,
        email: deleted.email,
        previousStatus: deleted.previous_status,
      },
      message: `${deleted.full_name} (${deleted.email}) and all associated classroom records have been permanently deleted.`,
    });
  } catch (err: unknown) {
    if (err instanceof ClassroomError) {
      return Response.json(
        { error: err.message },
        { status: err.statusCode },
      );
    }

    console.error(
      "Recruiter delete classroom participant error:",
      err instanceof Error ? err.message : "Unknown error",
    );
    return Response.json(
      { error: "An unexpected error occurred while deleting the participant." },
      { status: 500 },
    );
  }
}
