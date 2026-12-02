"use client";

import { useCallback, useEffect, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
import { parseDeleteParticipantError } from "@/lib/classroom/delete-ui";
import { DeleteParticipantModal } from "./delete-participant-modal";

type ClassroomStatus =
  | "assigned"
  | "in_progress"
  | "submitted"
  | "expired"
  | "marked"
  | "revoked";

interface ParticipantRow {
  id: string;
  assessmentKey: string;
  fullName: string;
  email: string;
  status: ClassroomStatus;
  assignedAt: string;
  startedAt: string | null;
  expiresAt: string | null;
  submittedAt: string | null;
  submission: {
    id: string;
    totalScore: number | null;
    maxScore: number | null;
    percentage: number | null;
    markedBy: string | null;
    markedAt: string | null;
    hasFeedback: boolean;
  } | null;
}

interface CohortStats {
  total: number;
  assigned: number;
  inProgress: number;
  submitted: number;
  expired: number;
  marked: number;
  revoked: number;
}

type FilterOption = "all" | ClassroomStatus;

interface ParsedBulkEntry {
  raw: string;
  fullName: string;
  email: string;
  isValid: boolean;
  validationError?: string;
}

const EMAIL_REGEX = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

function parseBulkLine(line: string): ParsedBulkEntry {
  const trimmed = line.trim();
  if (!trimmed) {
    return { raw: line, fullName: "", email: "", isValid: false, validationError: "Empty line" };
  }

  let name = "";
  let email = "";

  // Support: "Name <email@example.com>"
  const angleMatch = trimmed.match(/^([^<]+)<([^>]+)>$/);
  if (angleMatch) {
    name = angleMatch[1].trim();
    email = angleMatch[2].trim().toLowerCase();
  } else if (trimmed.includes(",")) {
    // Support: "Name, email@example.com"
    const parts = trimmed.split(",");
    name = parts[0].trim();
    email = parts.slice(1).join(",").trim().toLowerCase();
  } else if (trimmed.includes("\t")) {
    // Support: "Name\temail@example.com"
    const parts = trimmed.split("\t");
    name = parts[0].trim();
    email = parts.slice(1).join("\t").trim().toLowerCase();
  } else if (trimmed.includes(":") || trimmed.includes(";")) {
    // Support: "Name: email@example.com"
    const parts = trimmed.split(/[:;]/);
    name = parts[0].trim();
    email = parts.slice(1).join(":").trim().toLowerCase();
  } else {
    // Fallback: last token is email, earlier tokens are name
    const tokens = trimmed.split(/\s+/);
    if (tokens.length >= 2) {
      email = tokens[tokens.length - 1].trim().toLowerCase();
      name = tokens.slice(0, tokens.length - 1).join(" ").trim();
    }
  }

  if (!name) {
    return { raw: line, fullName: "", email, isValid: false, validationError: "Missing name" };
  }
  if (!email || !EMAIL_REGEX.test(email)) {
    return { raw: line, fullName: name, email, isValid: false, validationError: "Invalid email format" };
  }

  return { raw: line, fullName: name, email, isValid: true };
}

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  try {
    const date = new Date(iso);
    return date.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

export function RecruiterClassroom() {
  const [participants, setParticipants] = useState<ParticipantRow[]>([]);
  const [stats, setStats] = useState<CohortStats | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<FilterOption>("all");

  // Assignment section state
  const [showAssignPanel, setShowAssignPanel] = useState(false);
  const [assignMode, setAssignMode] = useState<"single" | "bulk">("single");
  const [singleName, setSingleName] = useState("");
  const [singleEmail, setSingleEmail] = useState("");
  const [bulkText, setBulkText] = useState("");
  const [isSubmittingAssign, setIsSubmittingAssign] = useState(false);
  const [assignmentResult, setAssignmentResult] = useState<{
    successCount: number;
    duplicateCount: number;
    errorCount: number;
    messages: string[];
  } | null>(null);

  // Revocation state
  const [revokeTarget, setRevokeTarget] = useState<ParticipantRow | null>(null);
  const [isRevoking, setIsRevoking] = useState(false);
  const [revokeFeedback, setRevokeFeedback] = useState<{ isError: boolean; message: string } | null>(
    null,
  );

  // Permanent deletion state
  const [deleteTarget, setDeleteTarget] = useState<ParticipantRow | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteModalError, setDeleteModalError] = useState<string | null>(null);

  const queryClassroomData = useCallback(
    async (currentSearch: string, currentFilter: FilterOption) => {
      const {
        data: { session },
        error: authError,
      } = await getSupabaseBrowserClient().auth.getSession();
      if (authError) throw authError;
      if (!session) throw new Error("Sign in with an authorised recruiter account.");

      const params = new URLSearchParams();
      if (currentSearch.trim()) params.set("search", currentSearch.trim());
      if (currentFilter !== "all") params.set("status", currentFilter);

      const response = await fetch(`/api/recruiter/classroom/participants?${params.toString()}`, {
        headers: { Authorization: `Bearer ${session.access_token}` },
        cache: "no-store",
      });

      const payload = await response.json();
      if (!response.ok) {
        throw new Error(payload.error ?? "Classroom cohort data could not be loaded.");
      }
      return payload;
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        setIsLoading(true);
        setError("");
        const payload = await queryClassroomData(search, statusFilter);
        if (!cancelled) {
          setParticipants(payload.participants ?? []);
          setStats(payload.stats ?? null);
          setIsLoading(false);
        }
      } catch (err: unknown) {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : "Classroom cohort data could not be loaded.",
          );
          setIsLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [search, statusFilter, queryClassroomData]);

  const reloadClassroomData = useCallback(async () => {
    try {
      setIsLoading(true);
      setError("");
      const payload = await queryClassroomData(search, statusFilter);
      setParticipants(payload.participants ?? []);
      setStats(payload.stats ?? null);
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : "Classroom cohort data could not be loaded.",
      );
    } finally {
      setIsLoading(false);
    }
  }, [search, statusFilter, queryClassroomData]);

  // Handle single participant assignment
  async function handleSingleAssign(e: React.FormEvent) {
    e.preventDefault();
    setAssignmentResult(null);
    const trimmedName = singleName.trim();
    const normalizedEmail = singleEmail.trim().toLowerCase();

    if (!trimmedName || !normalizedEmail || !EMAIL_REGEX.test(normalizedEmail)) {
      setAssignmentResult({
        successCount: 0,
        duplicateCount: 0,
        errorCount: 1,
        messages: ["Please provide a valid participant full name and email address."],
      });
      return;
    }

    setIsSubmittingAssign(true);
    try {
      const {
        data: { session },
      } = await getSupabaseBrowserClient().auth.getSession();
      if (!session) throw new Error("Session expired. Please sign in again.");

      const res = await fetch("/api/recruiter/classroom/participants", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ fullName: trimmedName, email: normalizedEmail }),
      });

      const payload = await res.json();
      if (res.status === 201) {
        setSingleName("");
        setSingleEmail("");
        setAssignmentResult({
          successCount: 1,
          duplicateCount: 0,
          errorCount: 0,
          messages: [`${trimmedName} (${normalizedEmail}) assigned successfully.`],
        });
        await reloadClassroomData();
      } else if (res.status === 409) {
        setAssignmentResult({
          successCount: 0,
          duplicateCount: 1,
          errorCount: 0,
          messages: [payload.error ?? `${normalizedEmail} is already assigned to this assessment.`],
        });
      } else {
        setAssignmentResult({
          successCount: 0,
          duplicateCount: 0,
          errorCount: 1,
          messages: [payload.error ?? "Failed to assign participant."],
        });
      }
    } catch (err: unknown) {
      setAssignmentResult({
        successCount: 0,
        duplicateCount: 0,
        errorCount: 1,
        messages: [err instanceof Error ? err.message : "Unexpected assignment error."],
      });
    } finally {
      setIsSubmittingAssign(false);
    }
  }

  // Handle bulk participant assignment
  async function handleBulkAssign() {
    setAssignmentResult(null);
    const lines = bulkText.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length === 0) {
      setAssignmentResult({
        successCount: 0,
        duplicateCount: 0,
        errorCount: 1,
        messages: ["Please paste at least one participant line."],
      });
      return;
    }

    const parsed = lines.map(parseBulkLine);
    const validEntries = parsed.filter((p) => p.isValid);
    const invalidEntries = parsed.filter((p) => !p.isValid);

    if (validEntries.length === 0) {
      setAssignmentResult({
        successCount: 0,
        duplicateCount: 0,
        errorCount: invalidEntries.length,
        messages: invalidEntries.map(
          (inv) => `Row "${inv.raw}": ${inv.validationError ?? "Invalid format"}`,
        ),
      });
      return;
    }

    setIsSubmittingAssign(true);
    let successCount = 0;
    let duplicateCount = 0;
    let errorCount = invalidEntries.length;
    const messages: string[] = invalidEntries.map(
      (inv) => `Invalid row: "${inv.raw}" (${inv.validationError})`,
    );

    try {
      const {
        data: { session },
      } = await getSupabaseBrowserClient().auth.getSession();
      if (!session) throw new Error("Session expired. Please sign in again.");

      for (const entry of validEntries) {
        try {
          const res = await fetch("/api/recruiter/classroom/participants", {
            method: "POST",
            headers: {
              Authorization: `Bearer ${session.access_token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ fullName: entry.fullName, email: entry.email }),
          });

          const data = await res.json();
          if (res.status === 201) {
            successCount += 1;
          } else if (res.status === 409) {
            duplicateCount += 1;
            messages.push(`Duplicate: ${entry.fullName} (${entry.email}) is already assigned.`);
          } else {
            errorCount += 1;
            messages.push(`Error for ${entry.fullName} (${entry.email}): ${data.error ?? "Failed"}`);
          }
        } catch {
          errorCount += 1;
          messages.push(`Network error assigning ${entry.fullName} (${entry.email}).`);
        }
      }

      setAssignmentResult({
        successCount,
        duplicateCount,
        errorCount,
        messages,
      });

      if (successCount > 0) {
        setBulkText("");
        await reloadClassroomData();
      }
    } catch (err: unknown) {
      setAssignmentResult({
        successCount,
        duplicateCount,
        errorCount: errorCount + 1,
        messages: [...messages, err instanceof Error ? err.message : "Bulk assignment failed."],
      });
    } finally {
      setIsSubmittingAssign(false);
    }
  }

  // Handle participant revocation
  async function handleConfirmRevoke() {
    if (!revokeTarget) return;
    setIsRevoking(true);
    setRevokeFeedback(null);

    try {
      const {
        data: { session },
      } = await getSupabaseBrowserClient().auth.getSession();
      if (!session) throw new Error("Session expired. Please sign in again.");

      const res = await fetch(
        `/api/recruiter/classroom/participants/${revokeTarget.id}/revoke`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${session.access_token}` },
        },
      );

      const payload = await res.json();
      if (!res.ok) {
        throw new Error(payload.error ?? "Failed to revoke participant.");
      }

      setRevokeFeedback({
        isError: false,
        message: payload.message ?? `Participant ${revokeTarget.fullName} has been revoked.`,
      });
      setRevokeTarget(null);
      await reloadClassroomData();
    } catch (err: unknown) {
      setRevokeFeedback({
        isError: true,
        message: err instanceof Error ? err.message : "Failed to revoke participant.",
      });
    } finally {
      setIsRevoking(false);
    }
  }

  // Handle permanent participant deletion
  async function handleConfirmDelete(confirmEmail: string) {
    if (!deleteTarget || isDeleting) return;
    setIsDeleting(true);
    setDeleteModalError(null);
    setRevokeFeedback(null);

    try {
      const {
        data: { session },
      } = await getSupabaseBrowserClient().auth.getSession();
      if (!session) throw new Error("Session expired. Please sign in again.");

      const res = await fetch(
        `/api/recruiter/classroom/participants/${deleteTarget.id}`,
        {
          method: "DELETE",
          headers: {
            Authorization: `Bearer ${session.access_token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ confirmEmail }),
        },
      );

      const payload = (await res.json().catch(() => null)) as
        | { message?: string; error?: string }
        | null;

      if (!res.ok) {
        const parsed = parseDeleteParticipantError(res.status, payload);
        if (parsed.alreadyDeleted) {
          setDeleteTarget(null);
          setRevokeFeedback({ isError: true, message: parsed.message });
          await reloadClassroomData();
          return;
        }
        setDeleteModalError(parsed.message);
        return;
      }

      setRevokeFeedback({
        isError: false,
        message:
          payload?.message ??
          `${deleteTarget.fullName} (${deleteTarget.email}) has been permanently deleted.`,
      });
      setDeleteTarget(null);
      await reloadClassroomData();
    } catch (err: unknown) {
      setDeleteModalError(
        err instanceof Error ? err.message : "Failed to permanently delete participant.",
      );
    } finally {
      setIsDeleting(false);
    }
  }

  const parsedBulkPreview = bulkText
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .map(parseBulkLine);
  const bulkValidCount = parsedBulkPreview.filter((p) => p.isValid).length;
  const bulkInvalidCount = parsedBulkPreview.filter((p) => !p.isValid).length;

  return (
    <main className="recruiter-page recruiter-classroom-shell">
      <header className="recruiter-classroom-header">
        <div className="flex items-center gap-3">
          <Link href="/recruiter/classroom" className="flex items-center">
            <Image
              src="/mustarred-logo-image.png"
              alt="Mustarred"
              width={112}
              height={30}
              className="h-7 w-auto object-contain"
              priority
            />
          </Link>
        </div>

        <nav aria-label="Recruiter sections" className="recruiter-classroom-nav">
          <Link
            href="/recruiter"
            className="recruiter-filter"
            style={{ textDecoration: "none", display: "inline-flex", alignItems: "center" }}
          >
            Recruitment Candidates
          </Link>
          <Link
            href="/recruiter/classroom"
            className="recruiter-filter active"
            style={{ textDecoration: "none", display: "inline-flex", alignItems: "center" }}
          >
            Classroom Assessments
          </Link>
          <Link
            href="/recruiter/sign-in"
            className="recruiter-filter"
            style={{ textDecoration: "none", display: "inline-flex", alignItems: "center" }}
          >
            Recruiter sign in
          </Link>
        </nav>
      </header>

      <h1>Classroom Assessments</h1>
      <p style={{ maxWidth: "760px", color: "var(--cr-muted, #66716a)" }}>
        Assign participants, monitor sitting progress, and review submitted assessments.
      </p>

      {/* Cohort Statistics */}
      {stats && (
        <div className="recruiter-stats" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))" }}>
          <div className="recruiter-stat">
            <strong>{stats.total}</strong> total
          </div>
          <div className="recruiter-stat">
            <strong>{stats.inProgress}</strong> in progress
          </div>
          <div className="recruiter-stat">
            <strong>{stats.submitted}</strong> submitted
          </div>
          <div className="recruiter-stat">
            <strong>{stats.expired}</strong> expired
          </div>
          <div className="recruiter-stat">
            <strong>{stats.marked}</strong> marked
          </div>
          <div className="recruiter-stat">
            <strong>{stats.revoked}</strong> revoked
          </div>
        </div>
      )}

      {/* Revocation Feedback Alert */}
      {revokeFeedback && (
        <div
          role="alert"
          style={{
            marginBlock: "16px",
            padding: "12px 16px",
            borderRadius: "6px",
            background: revokeFeedback.isError ? "#fee2e2" : "#dcfce7",
            color: revokeFeedback.isError ? "#991b1b" : "#166534",
            border: `1px solid ${revokeFeedback.isError ? "#f87171" : "#86efac"}`,
            fontSize: "13px",
            fontWeight: 500,
          }}
        >
          {revokeFeedback.message}
        </div>
      )}

      {/* Participant Assignment Panel */}
      <section
        className="classroom-card"
        style={{
          marginBlock: "24px",
          padding: "20px",
          borderRadius: "8px",
        }}
      >
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h2 style={{ fontSize: "16px", margin: 0, fontWeight: 700 }}>Assign Participants</h2>
            <p style={{ margin: "4px 0 0", fontSize: "13px", color: "var(--cr-muted, #66716a)" }}>
              Add participants to this assessment by name and email.
            </p>
          </div>
          <button
            type="button"
            className="recruiter-filter w-full sm:w-auto"
            onClick={() => setShowAssignPanel((prev) => !prev)}
            style={{ minHeight: "40px" }}
          >
            {showAssignPanel ? "Hide Assignment Form" : "+ Assign Participants"}
          </button>
        </div>

        {showAssignPanel && (
          <div style={{ marginTop: "18px", borderTop: "1px solid var(--line, #e2e8f0)", paddingTop: "16px" }}>
            <div style={{ display: "flex", gap: "8px", marginBottom: "16px" }}>
              <button
                type="button"
                className={`recruiter-filter ${assignMode === "single" ? "active" : ""}`}
                onClick={() => setAssignMode("single")}
              >
                Single Entry
              </button>
              <button
                type="button"
                className={`recruiter-filter ${assignMode === "bulk" ? "active" : ""}`}
                onClick={() => setAssignMode("bulk")}
              >
                Bulk Entry (Paste)
              </button>
            </div>

            {assignMode === "single" ? (
              <form onSubmit={handleSingleAssign} style={{ display: "flex", flexWrap: "wrap", gap: "12px", alignItems: "flex-end" }}>
                <div style={{ flex: "1 1 240px" }}>
                  <label htmlFor="single-name" style={{ display: "block", fontSize: "12px", fontWeight: 700, marginBottom: "4px" }}>
                    Participant Full Name
                  </label>
                  <input
                    id="single-name"
                    type="text"
                    required
                    placeholder="e.g. Jane Doe"
                    value={singleName}
                    onChange={(e) => setSingleName(e.target.value)}
                    className="recruiter-search"
                    style={{ width: "100%" }}
                  />
                </div>
                <div style={{ flex: "1 1 240px" }}>
                  <label htmlFor="single-email" style={{ display: "block", fontSize: "12px", fontWeight: 700, marginBottom: "4px" }}>
                    Email Address
                  </label>
                  <input
                    id="single-email"
                    type="email"
                    required
                    placeholder="jane@example.com"
                    value={singleEmail}
                    onChange={(e) => setSingleEmail(e.target.value)}
                    className="recruiter-search"
                    style={{ width: "100%" }}
                  />
                </div>
                <button
                  type="submit"
                  disabled={isSubmittingAssign}
                  className="recruiter-filter active"
                  style={{ minHeight: "44px", padding: "0 20px" }}
                >
                  {isSubmittingAssign ? "Assigning…" : "Assign Participant"}
                </button>
              </form>
            ) : (
              <div>
                <label htmlFor="bulk-text" style={{ display: "block", fontSize: "12px", fontWeight: 700, marginBottom: "4px" }}>
                  Paste Participant Entries (One per line: &quot;Full Name, email@domain.com&quot; or &quot;Full Name &lt;email&gt;&quot;)
                </label>
                <textarea
                  id="bulk-text"
                  rows={5}
                  value={bulkText}
                  onChange={(e) => setBulkText(e.target.value)}
                  placeholder={"Jane Doe, jane@example.com\nJohn Smith <john@example.com>\nAlice Brown\talice@example.com"}
                  style={{
                    width: "100%",
                    padding: "10px",
                    borderRadius: "6px",
                    border: "1px solid var(--line, #cbd5e1)",
                    fontFamily: "monospace",
                    fontSize: "13px",
                    lineHeight: "1.4",
                  }}
                />
                {parsedBulkPreview.length > 0 && (
                  <div style={{ marginBlock: "8px", fontSize: "12px", color: "var(--ink-light, #64748b)" }}>
                    Preview: <strong style={{ color: "#166534" }}>{bulkValidCount} valid</strong>
                    {bulkInvalidCount > 0 && <span style={{ color: "#991b1b", marginLeft: "8px" }}>({bulkInvalidCount} invalid)</span>}
                  </div>
                )}
                <button
                  type="button"
                  disabled={isSubmittingAssign || bulkValidCount === 0}
                  onClick={() => void handleBulkAssign()}
                  className="recruiter-filter active"
                  style={{ minHeight: "40px", padding: "0 20px", marginTop: "8px" }}
                >
                  {isSubmittingAssign ? "Processing…" : `Assign ${bulkValidCount} Valid Participants`}
                </button>
              </div>
            )}

            {/* Assignment Results Banner */}
            {assignmentResult && (
              <div
                style={{
                  marginTop: "16px",
                  padding: "12px 16px",
                  borderRadius: "6px",
                  background: assignmentResult.errorCount > 0 ? "#fff1f2" : "#f0fdf4",
                  border: `1px solid ${assignmentResult.errorCount > 0 ? "#fecdd3" : "#bbf7d0"}`,
                  fontSize: "13px",
                }}
              >
                <div style={{ fontWeight: 700, marginBottom: "4px" }}>
                  {assignmentResult.successCount} added · {assignmentResult.duplicateCount} duplicate(s) · {assignmentResult.errorCount} error(s)
                </div>
                {assignmentResult.messages.length > 0 && (
                  <ul style={{ margin: 0, paddingLeft: "18px", fontSize: "12px" }}>
                    {assignmentResult.messages.map((msg, idx) => (
                      <li key={idx}>{msg}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Filter & Search Toolbar */}
      <div className="recruiter-controls">
        <input
          className="recruiter-search"
          type="text"
          placeholder="Search by participant name or email…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />

        <div className="recruiter-filters">
          {(
            [
              { value: "all", label: "All" },
              { value: "assigned", label: "Assigned" },
              { value: "in_progress", label: "In Progress" },
              { value: "submitted", label: "Submitted" },
              { value: "expired", label: "Expired" },
              { value: "marked", label: "Marked" },
              { value: "revoked", label: "Revoked" },
            ] as Array<{ value: FilterOption; label: string }>
          ).map((f) => (
            <button
              key={f.value}
              className={`recruiter-filter ${statusFilter === f.value ? "active" : ""}`}
              onClick={() => setStatusFilter(f.value)}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Data States */}
      {isLoading && <p role="status" style={{ marginBlock: "24px" }}>Loading participants…</p>}
      {error && <p className="demo-error" role="alert">{error}</p>}

      {!isLoading && !error && participants.length === 0 && (
        <div style={{ marginBlock: "36px", textAlign: "center", color: "var(--cr-muted, #66716a)" }}>
          <p style={{ fontSize: "15px" }}>No participants match your current search or filter.</p>
          <p style={{ fontSize: "13px" }}>Use &quot;+ Assign Participants&quot; above to add participants.</p>
        </div>
      )}

      {/* Participants List (Desktop Table + Mobile Cards) */}
      {!isLoading && !error && participants.length > 0 && (
        <>
          <div className="recruiter-table-wrap hidden md:block">
            <table className="recruiter-table">
              <thead>
                <tr>
                  <th scope="col">Participant</th>
                  <th scope="col">Email</th>
                  <th scope="col">Status</th>
                  <th scope="col">Score</th>
                  <th scope="col">Last Activity</th>
                  <th scope="col" style={{ textAlign: "right" }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {participants.map((p) => {
                  let statusBadgeColor = "#f1f5f9";
                  let statusTextColor = "#334155";
                  if (p.status === "assigned") {
                    statusBadgeColor = "#e0f2fe";
                    statusTextColor = "#0369a1";
                  } else if (p.status === "in_progress") {
                    statusBadgeColor = "#fef9c3";
                    statusTextColor = "#854d0e";
                  } else if (p.status === "submitted") {
                    statusBadgeColor = "#e0e7ff";
                    statusTextColor = "#3730a3";
                  } else if (p.status === "expired") {
                    statusBadgeColor = "#ffedd5";
                    statusTextColor = "#9a3412";
                  } else if (p.status === "marked") {
                    statusBadgeColor = "#dcfce7";
                    statusTextColor = "#166534";
                  } else if (p.status === "revoked") {
                    statusBadgeColor = "#fee2e2";
                    statusTextColor = "#991b1b";
                  }

                  const canRevoke = p.status === "assigned" || p.status === "in_progress";
                  const isReadyToMark = p.status === "submitted" || p.status === "expired";
                  const isMarked = p.status === "marked";

                  return (
                    <tr key={p.id}>
                      <th scope="row" style={{ fontWeight: 700 }}>
                        <Link href={`/recruiter/classroom/${p.id}`} style={{ textDecoration: "none", color: "inherit" }}>
                          {p.fullName}
                        </Link>
                      </th>
                      <td>{p.email}</td>
                      <td>
                        <span
                          style={{
                            display: "inline-block",
                            padding: "2px 8px",
                            borderRadius: "4px",
                            fontSize: "11px",
                            fontWeight: 700,
                            textTransform: "uppercase",
                            background: statusBadgeColor,
                            color: statusTextColor,
                          }}
                        >
                          {p.status.replace("_", " ")}
                        </span>
                      </td>
                      <td>
                        {isMarked && p.submission && p.submission.totalScore !== null ? (
                          <span style={{ fontWeight: 600, color: "#166534" }}>
                            {p.submission.totalScore}/{p.submission.maxScore} ({p.submission.percentage}%)
                          </span>
                        ) : isReadyToMark ? (
                          <span style={{ color: "#d97706", fontWeight: 500 }}>
                            {p.status === "submitted" ? "Submitted (Pending mark)" : "Expired (Pending mark)"}
                          </span>
                        ) : p.status === "in_progress" ? (
                          <span style={{ color: "#854d0e" }}>In progress</span>
                        ) : p.status === "assigned" ? (
                          <span style={{ color: "#64748b" }}>Not started</span>
                        ) : (
                          <span style={{ color: "#991b1b" }}>Revoked</span>
                        )}
                      </td>
                      <td style={{ fontSize: "12px", color: "var(--cr-muted, #66716a)" }}>
                        {p.submission?.markedAt
                          ? `Marked ${formatDate(p.submission.markedAt)}`
                          : p.submittedAt
                            ? `Submitted ${formatDate(p.submittedAt)}`
                            : p.startedAt
                              ? `Started ${formatDate(p.startedAt)}`
                              : `Assigned ${formatDate(p.assignedAt)}`}
                      </td>
                      <td style={{ textAlign: "right" }}>
                        <div style={{ display: "inline-flex", gap: "8px", alignItems: "center" }}>
                          <Link
                            href={`/recruiter/classroom/${p.id}`}
                            className="recruiter-filter"
                            style={{
                              padding: "4px 10px",
                              minHeight: "32px",
                              fontSize: "12px",
                              textDecoration: "none",
                              display: "inline-flex",
                              alignItems: "center",
                            }}
                          >
                            {isReadyToMark ? "Mark & Review" : isMarked ? "View Marks" : "Details"}
                          </Link>
                          {canRevoke && (
                            <button
                              type="button"
                              onClick={() => setRevokeTarget(p)}
                              style={{
                                padding: "4px 10px",
                                minHeight: "32px",
                                fontSize: "12px",
                                border: "1px solid #fca5a5",
                                borderRadius: "6px",
                                background: "#fff",
                                color: "#dc2626",
                                cursor: "pointer",
                                fontWeight: 600,
                              }}
                            >
                              Revoke
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setDeleteModalError(null);
                              setDeleteTarget(p);
                            }}
                            style={{
                              padding: "4px 10px",
                              minHeight: "32px",
                              fontSize: "12px",
                              border: "1px solid #fecdd3",
                              borderRadius: "6px",
                              background: "#fff1f2",
                              color: "#991b1b",
                              cursor: "pointer",
                              fontWeight: 600,
                            }}
                          >
                            Delete
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="md:hidden space-y-3 mt-5">
            {participants.map((p) => {
              let statusBadgeColor = "#f1f5f9";
              let statusTextColor = "#334155";
              if (p.status === "assigned") {
                statusBadgeColor = "#e0f2fe";
                statusTextColor = "#0369a1";
              } else if (p.status === "in_progress") {
                statusBadgeColor = "#fef9c3";
                statusTextColor = "#854d0e";
              } else if (p.status === "submitted") {
                statusBadgeColor = "#e0e7ff";
                statusTextColor = "#3730a3";
              } else if (p.status === "expired") {
                statusBadgeColor = "#ffedd5";
                statusTextColor = "#9a3412";
              } else if (p.status === "marked") {
                statusBadgeColor = "#dcfce7";
                statusTextColor = "#166534";
              } else if (p.status === "revoked") {
                statusBadgeColor = "#fee2e2";
                statusTextColor = "#991b1b";
              }

              const canRevoke = p.status === "assigned" || p.status === "in_progress";
              const isReadyToMark = p.status === "submitted" || p.status === "expired";
              const isMarked = p.status === "marked";

              return (
                <article
                  key={p.id}
                  className="classroom-card rounded-xl p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <Link
                        href={`/recruiter/classroom/${p.id}`}
                        className="font-bold text-sm text-[#202722] block truncate"
                      >
                        {p.fullName}
                      </Link>
                      <div className="text-xs text-[#66716a] truncate mt-0.5">
                        {p.email}
                      </div>
                    </div>
                    <span
                      style={{
                        display: "inline-block",
                        padding: "2px 8px",
                        borderRadius: "4px",
                        fontSize: "11px",
                        fontWeight: 700,
                        textTransform: "uppercase",
                        background: statusBadgeColor,
                        color: statusTextColor,
                        flexShrink: 0,
                      }}
                    >
                      {p.status.replace("_", " ")}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#66716a] border-t border-[#efeee8] pt-2.5">
                    <div>
                      {isMarked && p.submission && p.submission.totalScore !== null ? (
                        <span className="font-semibold text-[#166534]">
                          Score: {p.submission.totalScore}/{p.submission.maxScore} ({p.submission.percentage}%)
                        </span>
                      ) : isReadyToMark ? (
                        <span className="text-amber-700 font-medium">Pending mark</span>
                      ) : p.status === "in_progress" ? (
                        <span>In progress</span>
                      ) : p.status === "assigned" ? (
                        <span>Not started</span>
                      ) : (
                        <span className="text-red-700">Revoked</span>
                      )}
                    </div>
                    <div>
                      {p.submission?.markedAt
                        ? `Marked ${formatDate(p.submission.markedAt)}`
                        : p.submittedAt
                          ? `Submitted ${formatDate(p.submittedAt)}`
                          : p.startedAt
                            ? `Started ${formatDate(p.startedAt)}`
                            : `Assigned ${formatDate(p.assignedAt)}`}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <Link
                      href={`/recruiter/classroom/${p.id}`}
                      className="recruiter-filter flex-1 text-center"
                      style={{
                        minHeight: "38px",
                        fontSize: "12px",
                        textDecoration: "none",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                      }}
                    >
                      {isReadyToMark ? "Mark & Review" : isMarked ? "View Marks" : "Details"}
                    </Link>
                    {canRevoke && (
                      <button
                        type="button"
                        onClick={() => setRevokeTarget(p)}
                        style={{
                          padding: "0 14px",
                          minHeight: "38px",
                          fontSize: "12px",
                          border: "1px solid #fca5a5",
                          borderRadius: "6px",
                          background: "#fff",
                          color: "#dc2626",
                          cursor: "pointer",
                          fontWeight: 600,
                        }}
                      >
                        Revoke
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteModalError(null);
                        setDeleteTarget(p);
                      }}
                      style={{
                        padding: "0 14px",
                        minHeight: "38px",
                        fontSize: "12px",
                        border: "1px solid #fecdd3",
                        borderRadius: "6px",
                        background: "#fff1f2",
                        color: "#991b1b",
                        cursor: "pointer",
                        fontWeight: 600,
                      }}
                    >
                      Delete
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}

      {/* Revocation Confirmation Modal */}
      {revokeTarget && (
        <div
          role="dialog"
          aria-modal="true"
          style={{
            position: "fixed",
            inset: 0,
            background: "rgba(0,0,0,0.4)",
            display: "grid",
            placeItems: "center",
            padding: "20px",
            zIndex: 1000,
          }}
        >
          <div
            style={{
              background: "#fff",
              borderRadius: "8px",
              maxWidth: "460px",
              width: "100%",
              padding: "24px",
              boxShadow: "0 20px 25px -5px rgba(0, 0, 0, 0.1)",
            }}
          >
            <h3 style={{ margin: "0 0 12px", fontSize: "18px", color: "#991b1b" }}>Confirm Participant Revocation</h3>
            <p style={{ fontSize: "14px", lineHeight: "1.5", color: "#334155" }}>
              Are you sure you want to revoke the assessment assignment for{" "}
              <strong>{revokeTarget.fullName}</strong> ({revokeTarget.email})?
            </p>
            <p style={{ fontSize: "13px", lineHeight: "1.4", color: "#64748b" }}>
              This action is permanent and will prevent the participant from starting or resuming their assessment sitting.
            </p>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px", marginTop: "20px" }}>
              <button
                type="button"
                disabled={isRevoking}
                onClick={() => setRevokeTarget(null)}
                className="recruiter-filter"
                style={{ minHeight: "36px" }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isRevoking}
                onClick={() => void handleConfirmRevoke()}
                style={{
                  minHeight: "36px",
                  padding: "0 16px",
                  borderRadius: "6px",
                  background: "#dc2626",
                  color: "#fff",
                  border: 0,
                  fontWeight: 700,
                  fontSize: "12px",
                  cursor: isRevoking ? "wait" : "pointer",
                }}
              >
                {isRevoking ? "Revoking…" : "Confirm Revoke"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Permanent Deletion Confirmation Modal */}
      {deleteTarget && (
        <DeleteParticipantModal
          target={deleteTarget}
          isDeleting={isDeleting}
          errorMessage={deleteModalError}
          onCancel={() => {
            if (!isDeleting) {
              setDeleteTarget(null);
              setDeleteModalError(null);
            }
          }}
          onConfirm={handleConfirmDelete}
        />
      )}
    </main>
  );
}
