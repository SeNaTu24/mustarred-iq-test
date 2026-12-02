export interface DeleteParticipantTarget {
  id: string;
  fullName: string;
  email: string;
  status: string;
}

/**
 * Checks whether the typed confirmation email matches the participant's email,
 * ignoring case and surrounding whitespace.
 */
export function doesDeleteConfirmationMatch(
  typedEmail: string,
  targetEmail: string,
): boolean {
  const normalizedTyped = typedEmail.trim().toLowerCase();
  const normalizedTarget = targetEmail.trim().toLowerCase();
  if (!normalizedTyped || !normalizedTarget) return false;
  return normalizedTyped === normalizedTarget;
}

/**
 * Normalizes API responses for permanent participant deletion,
 * including the concurrent case where another recruiter already deleted the row (404).
 */
export function parseDeleteParticipantError(
  status: number,
  payload: { error?: string } | null,
): { message: string; alreadyDeleted: boolean } {
  if (status === 404) {
    return {
      message:
        "This participant has already been deleted. The participant list has been refreshed.",
      alreadyDeleted: true,
    };
  }

  return {
    message:
      payload?.error ||
      "Failed to permanently delete the classroom participant.",
    alreadyDeleted: false,
  };
}
