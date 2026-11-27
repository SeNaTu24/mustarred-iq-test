import { authenticateRecruiter } from "@/lib/assessment/server";
import {
  createClassroomParticipant,
  findClassroomParticipantsByEmail,
  listClassroomParticipants,
  ClassroomError,
} from "@/lib/classroom/server";
import {
  ACTIVE_CLASSROOM_ASSESSMENT_KEY,
  CLASSROOM_ASSESSMENTS,
} from "@/lib/classroom/questions";
import type { ClassroomParticipantStatus } from "@/lib/classroom/types";

const EMAIL_REGEX = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

/**
 * GET: Lists Classroom participants and their submission/marking details.
 * Supports search (by name or email) and status filtering.
 */
export async function GET(request: Request) {
  const auth = await authenticateRecruiter(request);
  if (auth.error) return auth.error;

  const url = new URL(request.url);
  const search = (url.searchParams.get("search") ?? "").trim().toLowerCase();
  const statusFilter = (url.searchParams.get("status") ?? "all").trim().toLowerCase();
  const assessmentKey = ACTIVE_CLASSROOM_ASSESSMENT_KEY;

  try {
    const allRows = (await listClassroomParticipants()).filter(
      (row) => Boolean(CLASSROOM_ASSESSMENTS[row.assessment_key]),
    );

    // Compute cohort statistics across all assigned participants
    const stats = {
      total: allRows.length,
      assigned: 0,
      inProgress: 0,
      submitted: 0,
      expired: 0,
      marked: 0,
      revoked: 0,
    };

    for (const row of allRows) {
      if (row.status === "assigned") stats.assigned += 1;
      else if (row.status === "in_progress") stats.inProgress += 1;
      else if (row.status === "submitted") stats.submitted += 1;
      else if (row.status === "expired") stats.expired += 1;
      else if (row.status === "marked") stats.marked += 1;
      else if (row.status === "revoked") stats.revoked += 1;
    }

    // Apply filtering and search
    let filtered = allRows;

    if (statusFilter !== "all") {
      filtered = filtered.filter((row) => row.status === statusFilter);
    }

    if (search) {
      filtered = filtered.filter(
        (row) =>
          row.full_name.toLowerCase().includes(search) ||
          row.email.toLowerCase().includes(search),
      );
    }

    // Map rows to safe recruiter dashboard output (session_token_hash is strictly omitted)
    const participants = filtered.map((row) => ({
      id: row.id,
      assessmentKey: row.assessment_key,
      fullName: row.full_name,
      email: row.email,
      status: row.status as ClassroomParticipantStatus,
      assignedAt: row.assigned_at,
      startedAt: row.started_at,
      expiresAt: row.expires_at,
      submittedAt: row.submitted_at,
      submission: row.submission
        ? {
            id: row.submission.id,
            totalScore: row.submission.total_score,
            maxScore: row.submission.max_score,
            percentage: row.submission.percentage,
            markedBy: row.submission.marked_by,
            markedAt: row.submission.marked_at,
            hasFeedback: Boolean(row.submission.ceo_feedback),
          }
        : null,
    }));

    return Response.json({
      assessmentKey,
      stats,
      participants,
    });
  } catch (err: unknown) {
    console.error(
      "Recruiter list classroom participants error:",
      err instanceof Error ? err.message : "Unknown error",
    );
    return Response.json(
      { error: "Could not retrieve classroom participants." },
      { status: 500 },
    );
  }
}

/**
 * POST: Assigns / pre-populates a new Classroom participant using their name and email.
 * Rejects duplicate assignments with 409 Conflict.
 */
export async function POST(request: Request) {
  const auth = await authenticateRecruiter(request);
  if (auth.error) return auth.error;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: "Invalid JSON request payload." },
      { status: 400 },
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
      { error: "Please provide a valid participant full name and email address." },
      { status: 400 },
    );
  }

  // Trusted server-side assessment key; browser cannot override
  const assessmentKey = ACTIVE_CLASSROOM_ASSESSMENT_KEY;

  try {
    const existingMatches = await findClassroomParticipantsByEmail(
      normalizedEmail,
      Object.keys(CLASSROOM_ASSESSMENTS),
    );
    if (existingMatches.length > 0) {
      return Response.json(
        {
          error: `A participant with email "${normalizedEmail}" is already assigned to a classroom assessment.`,
        },
        { status: 409 },
      );
    }

    const participant = await createClassroomParticipant({
      assessmentKey,
      fullName: trimmedName,
      email: normalizedEmail,
    });

    return Response.json(
      {
        participant: {
          id: participant.id,
          assessmentKey: participant.assessment_key,
          fullName: participant.full_name,
          email: participant.email,
          status: participant.status,
          assignedAt: participant.assigned_at,
        },
      },
      { status: 201 },
    );
  } catch (err: unknown) {
    if (err instanceof ClassroomError && err.code === "23505") {
      return Response.json(
        {
          error: `A participant with email "${normalizedEmail}" is already assigned to this assessment.`,
        },
        { status: 409 },
      );
    }

    console.error(
      "Recruiter create classroom participant error:",
      err instanceof Error ? err.message : "Unknown error",
    );
    return Response.json(
      { error: "An unexpected error occurred while assigning the participant." },
      { status: 500 },
    );
  }
}
