import { timingSafeEqual } from "node:crypto";
import {
  getParticipantSessionToken,
  hashSessionToken,
  isValidParticipantId,
} from "@/lib/classroom/session";
import { getClassroomParticipantById } from "@/lib/classroom/server";
import type { ClassroomParticipant } from "@/lib/classroom/types";

export interface AuthenticatedParticipantSession {
  participant: ClassroomParticipant;
  tokenHash: string;
  rawToken: string;
}

export type ClassroomAuthResult =
  | { session: AuthenticatedParticipantSession; errorResponse?: never }
  | { session?: never; errorResponse: Response };

/**
 * Common security and cache headers applied to all Classroom participant API responses.
 * Prevents caching of sensitive assessment data and disables referrer leakage.
 */
export const CLASSROOM_SECURITY_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
  Pragma: "no-cache",
  Expires: "0",
  "Referrer-Policy": "no-referrer",
} as const;

function hashesMatchTimingSafe(
  expectedHash: string | null,
  actualHash: string,
): boolean {
  if (!expectedHash) {
    return false;
  }
  const expectedBuf = Buffer.from(expectedHash, "utf8");
  const actualBuf = Buffer.from(actualHash, "utf8");
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, actualBuf);
}

/**
 * Authenticates a Classroom participant request:
 * 1. Validates participant UUID format.
 * 2. Reads raw token from participant-scoped HttpOnly cookie.
 * 3. Hashes token via SHA-256 and compares to database session_token_hash.
 * 4. Rejects missing, invalid, or mismatched session credentials.
 */
export async function authenticateClassroomRequest(
  participantId: string,
): Promise<ClassroomAuthResult> {
  if (!isValidParticipantId(participantId)) {
    return {
      errorResponse: Response.json(
        { error: "Invalid participant identifier format." },
        { status: 400, headers: CLASSROOM_SECURITY_HEADERS },
      ),
    };
  }

  const rawToken = await getParticipantSessionToken(participantId);
  if (!rawToken) {
    return {
      errorResponse: Response.json(
        { error: "Unauthorized session. Please start or resume your assessment from the classroom portal." },
        { status: 401, headers: CLASSROOM_SECURITY_HEADERS },
      ),
    };
  }

  const tokenHash = hashSessionToken(rawToken);
  const participant = await getClassroomParticipantById(participantId);

  if (!participant) {
    return {
      errorResponse: Response.json(
        { error: "Classroom participant record not found." },
        { status: 404, headers: CLASSROOM_SECURITY_HEADERS },
      ),
    };
  }

  if (!hashesMatchTimingSafe(participant.session_token_hash, tokenHash)) {
    return {
      errorResponse: Response.json(
        { error: "Session token mismatch or invalidated session. Multiple sessions are prohibited." },
        { status: 403, headers: CLASSROOM_SECURITY_HEADERS },
      ),
    };
  }

  return {
    session: {
      participant,
      tokenHash,
      rawToken,
    },
  };
}
