"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Image from "next/image";
import Link from "next/link";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

interface QuestionDetail {
  id: string;
  section: string;
  title: string;
  prompt: string;
  type: string;
  maxScore: number;
  options?: Array<{ id: string; label: string }>;
  answerKey?: string | string[];
  markingGuide?: string;
}

interface ParticipantDetailPayload {
  participant: {
    id: string;
    assessmentKey: string;
    fullName: string;
    email: string;
    status: string;
    assignedAt: string;
    startedAt: string | null;
    expiresAt: string | null;
    submittedAt: string | null;
  };
  submission: {
    id: string;
    answers: Record<string, unknown>;
    manualMarks: Record<string, { score: number; maxScore: number; comment?: string } | number>;
    totalScore: number | null;
    maxScore: number | null;
    percentage: number | null;
    markedBy: string | null;
    markedAt: string | null;
    ceoFeedback: string | null;
    createdAt: string;
    updatedAt: string;
  } | null;
  questions: QuestionDetail[];
}

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function formatCandidateAnswer(response: unknown, options?: Array<{ id: string; label: string }>): string {
  if (response === undefined || response === null || response === "") {
    return "No response provided.";
  }
  if (typeof response === "string") {
    const matchedOption = options?.find((o) => o.id === response);
    if (matchedOption) {
      return `Option ${matchedOption.id}: ${matchedOption.label}`;
    }
    return response;
  }
  return JSON.stringify(response, null, 2);
}

export function RecruiterParticipantDetail({ participantId }: { participantId: string }) {
  const [data, setData] = useState<ParticipantDetailPayload | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [markInputs, setMarkInputs] = useState<Record<string, string>>({});
  const [ceoFeedback, setCeoFeedback] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [submitSuccess, setSubmitSuccess] = useState("");

  const fetchDetail = useCallback(async (): Promise<ParticipantDetailPayload> => {
    const {
      data: { session },
      error: authError,
    } = await getSupabaseBrowserClient().auth.getSession();
    if (authError) throw authError;
    if (!session) throw new Error("Please sign in with an authorised recruiter account.");

    const res = await fetch(`/api/recruiter/classroom/participants/${participantId}`, {
      headers: { Authorization: `Bearer ${session.access_token}` },
      cache: "no-store",
    });

    const payload = await res.json();
    if (!res.ok) {
      throw new Error(payload.error ?? "Failed to load participant assessment details.");
    }

    return payload as ParticipantDetailPayload;
  }, [participantId]);

  useEffect(() => {
    let cancelled = false;

    async function loadDetail() {
      try {
        setIsLoading(true);
        setError("");
        const payload = await fetchDetail();

        if (!cancelled) {
          setData(payload);
          const initialMarks: Record<string, string> = {};
          for (const q of payload.questions) {
            const existing = payload.submission?.manualMarks?.[q.id];
            if (typeof existing === "number") {
              initialMarks[q.id] = String(existing);
            } else if (typeof existing === "object" && existing !== null) {
              initialMarks[q.id] = String(existing.score);
            } else {
              initialMarks[q.id] = "";
            }
          }
          setMarkInputs(initialMarks);
          setCeoFeedback(payload.submission?.ceoFeedback ?? "");
        }
      } catch (err: unknown) {
        if (!cancelled) {
          setError(
            err instanceof Error ? err.message : "Failed to load participant details.",
          );
        }
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    void loadDetail();

    return () => {
      cancelled = true;
    };
  }, [fetchDetail]);

  if (isLoading) {
    return (
      <main className="recruiter-page recruiter-classroom-shell">
        <p role="status">Loading participant details…</p>
      </main>
    );
  }

  if (error || !data) {
    return (
      <main className="recruiter-page recruiter-classroom-shell">
        <p><Link href="/recruiter/classroom">← Back to Classroom Assessments</Link></p>
        <p className="demo-error" role="alert">{error || "Participant record could not be loaded."}</p>
      </main>
    );
  }

  const { participant, submission, questions } = data;
  const isMarked = participant.status === "marked";
  const isSubmittedOrExpired = participant.status === "submitted" || participant.status === "expired";
  const canMark = isSubmittedOrExpired && !isMarked && Boolean(submission);

  const rubricMaxScore = questions.reduce((sum, q) => sum + q.maxScore, 0);
  let previewTotalRaw = 0;
  let allQuestionsValid = questions.length > 0;

  for (const q of questions) {
    const raw = (markInputs[q.id] ?? "").trim();
    if (raw === "") {
      allQuestionsValid = false;
      continue;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > q.maxScore) {
      allQuestionsValid = false;
      continue;
    }
    previewTotalRaw += parsed;
  }

  const previewTotalScore = Number(previewTotalRaw.toFixed(2));
  const previewPercentage =
    rubricMaxScore > 0 ? Number(((previewTotalScore / rubricMaxScore) * 100).toFixed(1)) : 0;

  async function handleSubmitMarks(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canMark || isSubmitting) return;

    setSubmitError("");
    setSubmitSuccess("");

    const manualMarks: Record<string, { score: number }> = {};
    for (const q of questions) {
      const raw = (markInputs[q.id] ?? "").trim();
      if (raw === "") {
        setSubmitError(`Please enter a mark for ${q.id} (${q.title}).`);
        return;
      }
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > q.maxScore) {
        setSubmitError(
          `Mark for ${q.id} must be a number between 0 and ${q.maxScore}.`,
        );
        return;
      }
      manualMarks[q.id] = { score: parsed };
    }

    setIsSubmitting(true);
    try {
      const {
        data: { session },
        error: authError,
      } = await getSupabaseBrowserClient().auth.getSession();
      if (authError) throw authError;
      if (!session) throw new Error("Please sign in with an authorised recruiter account.");

      const res = await fetch(
        `/api/recruiter/classroom/participants/${participantId}/mark`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${session.access_token}`,
          },
          body: JSON.stringify({
            manualMarks,
            ceoFeedback: ceoFeedback.trim() || null,
          }),
        },
      );

      const payload = (await res.json()) as {
        error?: string;
        result?: {
          totalScore: number;
          maxScore: number;
          percentage: number;
        };
      };

      if (!res.ok) {
        throw new Error(payload.error ?? "Failed to save submission marks.");
      }

      const refreshed = await fetchDetail();
      setData(refreshed);
      setCeoFeedback(refreshed.submission?.ceoFeedback ?? "");
      setSubmitSuccess(
        payload.result
          ? `Marks saved: ${payload.result.totalScore} / ${payload.result.maxScore} pts (${payload.result.percentage}%).`
          : "Marks saved successfully.",
      );
    } catch (err: unknown) {
      setSubmitError(
        err instanceof Error ? err.message : "Failed to save submission marks.",
      );
    } finally {
      setIsSubmitting(false);
    }
  }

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
        </nav>
      </header>

      <p style={{ marginBlock: "0 12px" }}>
        <Link href="/recruiter/classroom">← Back to Classroom Assessments</Link>
      </p>

      <div className="flex flex-col sm:flex-row sm:justify-between sm:items-baseline gap-2.5 mt-4">
        <div className="min-w-0">
          <h1 style={{ margin: 0, fontSize: "clamp(22px, 4vw, 28px)" }}>{participant.fullName}</h1>
          <p className="truncate" style={{ margin: "4px 0 0", color: "var(--cr-muted, #66716a)", fontSize: "14px" }}>
            {participant.email}
          </p>
        </div>

        <span
          style={{
            display: "inline-block",
            padding: "4px 12px",
            borderRadius: "4px",
            fontSize: "12px",
            fontWeight: 700,
            textTransform: "uppercase",
            background: isMarked ? "#dcfce7" : isSubmittedOrExpired ? "#e0e7ff" : "#f1f5f9",
            color: isMarked ? "#166534" : isSubmittedOrExpired ? "#3730a3" : "#334155",
          }}
        >
          {participant.status.replace("_", " ")}
        </span>
      </div>

      {/* Session Timeline Summary */}
      <section className="recruiter-summary" style={{ marginTop: "20px" }}>
        <h2 style={{ fontSize: "15px", marginBottom: "12px", color: "#334155" }}>Session Lifecycle</h2>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 sm:gap-4 text-[13px]">
          <div>
            <strong style={{ display: "block", color: "#64748b", fontSize: "11px", textTransform: "uppercase" }}>Assigned</strong>
            {formatDate(participant.assignedAt)}
          </div>
          <div>
            <strong style={{ display: "block", color: "#64748b", fontSize: "11px", textTransform: "uppercase" }}>Started</strong>
            {formatDate(participant.startedAt)}
          </div>
          <div>
            <strong style={{ display: "block", color: "#64748b", fontSize: "11px", textTransform: "uppercase" }}>Deadline / Expired</strong>
            {formatDate(participant.expiresAt)}
          </div>
          <div>
            <strong style={{ display: "block", color: "#64748b", fontSize: "11px", textTransform: "uppercase" }}>Submitted</strong>
            {formatDate(participant.submittedAt)}
          </div>
        </div>
      </section>

      {/* Evaluator Marks & Feedback Summary (if already marked) */}
      {isMarked && submission && (
        <section
          style={{
            marginBlock: "20px",
            padding: "20px",
            border: "1px solid #86efac",
            borderRadius: "8px",
            background: "#f0fdf4",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "12px" }}>
            <div>
              <h2 style={{ margin: 0, fontSize: "16px", color: "#166534" }}>Completed Evaluation</h2>
              <p style={{ margin: "4px 0 0", fontSize: "13px", color: "#15803d" }}>
                Marked on {formatDate(submission.markedAt)}
              </p>
            </div>
            <div style={{ fontSize: "24px", fontWeight: 700, color: "#166534" }}>
              {submission.totalScore} / {submission.maxScore} pts ({submission.percentage}%)
            </div>
          </div>

          {submission.ceoFeedback && (
            <div style={{ marginTop: "16px", borderTop: "1px solid #bbf7d0", paddingTop: "12px" }}>
              <strong style={{ display: "block", fontSize: "12px", color: "#166534", marginBottom: "4px" }}>
                Evaluator Feedback
              </strong>
              <p style={{ margin: 0, fontSize: "13px", whiteSpace: "pre-wrap", color: "#14532d" }}>
                {submission.ceoFeedback}
              </p>
            </div>
          )}
        </section>
      )}

      {/* Evaluation Ready Banner */}
      {isSubmittedOrExpired && !isMarked && (
        <div
          style={{
            marginBlock: "20px",
            padding: "16px 20px",
            borderRadius: "8px",
            background: "#fef3c7",
            border: "1px solid #fde68a",
            color: "#92400e",
          }}
        >
          <h3 style={{ margin: 0, fontSize: "15px" }}>
            {participant.status === "submitted" ? "Assessment Submitted — Ready for Review" : "Assessment Expired — Ready for Review"}
          </h3>
          <p style={{ margin: "4px 0 0", fontSize: "13px" }}>
            Review candidate responses below against the confidential answer keys and marking guidance, then enter marks and feedback to finalize.
          </p>
        </div>
      )}

      {submitSuccess && (
        <div
          role="status"
          style={{
            marginBlock: "16px",
            padding: "14px 18px",
            borderRadius: "8px",
            background: "#dcfce7",
            border: "1px solid #86efac",
            color: "#166534",
            fontSize: "14px",
            fontWeight: 600,
          }}
        >
          {submitSuccess}
        </div>
      )}

      {submitError && (
        <p className="demo-error" role="alert" style={{ marginBlock: "16px" }}>
          {submitError}
        </p>
      )}

      {/* Unstarted notice */}
      {participant.status === "assigned" && (
        <p style={{ color: "#64748b", fontSize: "14px", marginBlock: "20px" }}>
          This participant has been invited and assigned, but has not yet started their assessment sitting.
        </p>
      )}

      {/* Item-by-item Questions and Answers */}
      <h2 style={{ fontSize: "18px", marginTop: "32px", marginBottom: "16px" }}>Assessment Questions &amp; Responses</h2>

      <form onSubmit={handleSubmitMarks}>
        <div style={{ display: "grid", gap: "20px" }}>
          {questions.map((q, idx) => {
            const candidateAns = submission?.answers ? submission.answers[q.id] : undefined;
            const markData = submission?.manualMarks ? submission.manualMarks[q.id] : undefined;
            const scoreAwarded =
              typeof markData === "number"
                ? markData
                : typeof markData === "object" && markData !== null
                  ? markData.score
                  : null;
            const comment =
              typeof markData === "object" && markData !== null && "comment" in markData
                ? markData.comment
                : undefined;

            return (
              <article
                key={q.id}
                className="classroom-card rounded-lg p-4 sm:p-5"
              >
                <div className="flex flex-col sm:flex-row sm:justify-between sm:items-baseline gap-2.5">
                  <div>
                    <span style={{ fontSize: "11px", fontWeight: 700, textTransform: "uppercase", color: "var(--cr-muted, #66716a)" }}>
                      {q.section}
                    </span>
                    <h3 style={{ margin: "2px 0 0", fontSize: "16px" }}>
                      {idx + 1}. {q.title}
                    </h3>
                  </div>
                  <div style={{ fontSize: "13px", fontWeight: 700, color: "#334155", flexShrink: 0 }}>
                    {isMarked && scoreAwarded !== null ? (
                      <span style={{ color: "#166534" }}>{scoreAwarded} / {q.maxScore} pts</span>
                    ) : canMark ? (
                      <label
                        htmlFor={`mark-${q.id}`}
                        style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}
                      >
                        <span>Mark:</span>
                        <input
                          id={`mark-${q.id}`}
                          type="number"
                          min={0}
                          max={q.maxScore}
                          step="any"
                          required
                          disabled={isSubmitting}
                          value={markInputs[q.id] ?? ""}
                          onChange={(event) => {
                            const nextVal = event.target.value;
                            setMarkInputs((prev) => ({ ...prev, [q.id]: nextVal }));
                          }}
                          style={{
                            width: "84px",
                            minHeight: "38px",
                            padding: "6px 8px",
                            border: "1px solid #d6d4ca",
                            borderRadius: "6px",
                            fontSize: "13px",
                            fontWeight: 600,
                          }}
                        />
                        <span>/ {q.maxScore} pts</span>
                      </label>
                    ) : (
                      <span>Max: {q.maxScore} pts</span>
                    )}
                  </div>
                </div>

              {/* Prompt */}
              <p style={{ marginBlock: "12px", fontSize: "14px", lineHeight: "1.5", color: "#1e293b" }}>
                {q.prompt}
              </p>

              {/* Multiple Choice Options List (if applicable) */}
              {q.options && q.options.length > 0 && (
                <div style={{ marginBottom: "16px", paddingLeft: "16px", fontSize: "13px", color: "#475569" }}>
                  {q.options.map((opt) => (
                    <div key={opt.id} style={{ marginBlock: "4px" }}>
                      <strong>{opt.id}.</strong> {opt.label}
                    </div>
                  ))}
                </div>
              )}

              {/* Candidate Response Block */}
              <div
                style={{
                  padding: "14px",
                  borderRadius: "6px",
                  background: "#f8fafc",
                  border: "1px solid #e2e8f0",
                  marginBottom: "14px",
                }}
              >
                <strong style={{ display: "block", fontSize: "11px", textTransform: "uppercase", color: "#64748b", marginBottom: "4px" }}>
                  Candidate Response
                </strong>
                <div style={{ fontSize: "13px", whiteSpace: "pre-wrap", color: "#0f172a" }}>
                  {formatCandidateAnswer(candidateAns, q.options)}
                </div>
              </div>

              {/* Confidential Rubric / Key Block (Recruiter Only) */}
              <div
                style={{
                  padding: "12px 14px",
                  borderRadius: "6px",
                  background: "#fef9c3",
                  border: "1px solid #fef08a",
                  fontSize: "12px",
                  color: "#854d0e",
                }}
              >
                <div style={{ fontWeight: 700, marginBottom: "4px" }}>
                  Confidential Answer Key &amp; Marking Rubric
                </div>
                {q.answerKey && (
                  <div style={{ marginBottom: "4px" }}>
                    <strong>Key:</strong>{" "}
                    {Array.isArray(q.answerKey) ? q.answerKey.join(", ") : String(q.answerKey)}
                  </div>
                )}
                {q.markingGuide && (
                  <div style={{ whiteSpace: "pre-wrap", lineHeight: "1.4" }}>
                    {q.markingGuide}
                  </div>
                )}
              </div>

              {/* Evaluator Comment on this Item (if marked) */}
              {comment && (
                <div style={{ marginTop: "10px", fontSize: "12px", color: "#15803d" }}>
                  <strong>Evaluator Note:</strong> {comment}
                </div>
              )}
            </article>
          );
        })}
        </div>

        {canMark && (
          <section
            className="classroom-card rounded-lg p-4 sm:p-5 mt-6"
          >
            <div className="flex flex-col sm:flex-row sm:justify-between sm:items-baseline gap-2 mb-4">
              <h2 style={{ margin: 0, fontSize: "17px", color: "#202722" }}>
                Finalize Marking &amp; Feedback
              </h2>
              <div style={{ fontSize: "16px", fontWeight: 700, color: "#202722" }}>
                Preview Total: {previewTotalScore} / {rubricMaxScore} pts ({previewPercentage}%)
                {!allQuestionsValid && (
                  <span style={{ marginLeft: "8px", fontSize: "12px", fontWeight: 500, color: "var(--cr-muted, #66716a)" }}>
                    (Enter all marks to finalize)
                  </span>
                )}
              </div>
            </div>

            <div style={{ marginBottom: "16px" }}>
              <label
                htmlFor="ceo-feedback"
                style={{
                  display: "block",
                  fontSize: "13px",
                  fontWeight: 600,
                  color: "#334155",
                  marginBottom: "6px",
                }}
              >
                Evaluator Feedback (optional)
              </label>
              <textarea
                id="ceo-feedback"
                rows={4}
                disabled={isSubmitting}
                value={ceoFeedback}
                onChange={(event) => setCeoFeedback(event.target.value)}
                placeholder="Enter overall feedback or commentary for this assessment..."
                style={{
                  width: "100%",
                  padding: "10px 12px",
                  border: "1px solid #d6d4ca",
                  borderRadius: "6px",
                  fontSize: "13px",
                  fontFamily: "inherit",
                  resize: "vertical",
                }}
              />
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={isSubmitting || !allQuestionsValid}
                className={
                  isSubmitting || !allQuestionsValid
                    ? "w-full sm:w-auto min-h-[44px]"
                    : "classroom-btn-primary w-full sm:w-auto min-h-[44px]"
                }
                style={{
                  padding: "10px 20px",
                  borderRadius: "6px",
                  border: "none",
                  background: isSubmitting || !allQuestionsValid ? "#94a3b8" : undefined,
                  color: "#fff",
                  fontSize: "14px",
                  fontWeight: 600,
                  cursor: isSubmitting || !allQuestionsValid ? "not-allowed" : "pointer",
                }}
              >
                {isSubmitting ? "Saving Marks…" : "Submit Final Marks"}
              </button>
            </div>
          </section>
        )}
      </form>
    </main>
  );
}
