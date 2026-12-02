"use client";

import { useState } from "react";
import {
  doesDeleteConfirmationMatch,
  type DeleteParticipantTarget,
} from "@/lib/classroom/delete-ui";

interface DeleteParticipantModalProps {
  target: DeleteParticipantTarget;
  isDeleting: boolean;
  errorMessage: string | null;
  onCancel: () => void;
  onConfirm: (confirmEmail: string) => Promise<void> | void;
}

export function DeleteParticipantModal({
  target,
  isDeleting,
  errorMessage,
  onCancel,
  onConfirm,
}: DeleteParticipantModalProps) {
  const [typedEmail, setTypedEmail] = useState("");
  const isMatch = doesDeleteConfirmationMatch(typedEmail, target.email);

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!isMatch || isDeleting) return;
    void onConfirm(typedEmail.trim());
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-participant-modal-title"
      style={{
        position: "fixed",
        inset: 0,
        background: "rgba(0,0,0,0.45)",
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
          maxWidth: "480px",
          width: "100%",
          padding: "24px",
          boxShadow: "0 20px 25px -5px rgba(0, 0, 0, 0.15)",
        }}
      >
        <h3
          id="delete-participant-modal-title"
          style={{ margin: "0 0 12px", fontSize: "18px", color: "#991b1b" }}
        >
          Permanently Delete Participant
        </h3>

        <div
          style={{
            background: "#f8fafc",
            border: "1px solid #e2e8f0",
            borderRadius: "6px",
            padding: "12px",
            marginBottom: "14px",
            fontSize: "13px",
            color: "#334155",
            lineHeight: "1.6",
          }}
        >
          <div>
            <strong>Name:</strong> {target.fullName}
          </div>
          <div>
            <strong>Email:</strong> {target.email}
          </div>
          <div>
            <strong>Current Status:</strong>{" "}
            <span style={{ textTransform: "uppercase", fontWeight: 700 }}>
              {target.status.replace("_", " ")}
            </span>
          </div>
        </div>

        <p style={{ fontSize: "13px", lineHeight: "1.5", color: "#475569", margin: "0 0 14px" }}>
          This action cannot be undone. Deleting this participant permanently removes their
          participant record along with all associated assessment answers, scores, and feedback.
        </p>

        {errorMessage && (
          <div
            role="alert"
            style={{
              background: "#fff1f2",
              border: "1px solid #fecdd3",
              color: "#991b1b",
              borderRadius: "6px",
              padding: "10px 12px",
              fontSize: "12px",
              marginBottom: "14px",
            }}
          >
            {errorMessage}
          </div>
        )}

        <form onSubmit={handleSubmit}>
          <label
            htmlFor="confirm-delete-email"
            style={{
              display: "block",
              fontSize: "12px",
              fontWeight: 600,
              color: "#334155",
              marginBottom: "6px",
            }}
          >
            Type <strong>{target.email}</strong> to confirm:
          </label>
          <input
            id="confirm-delete-email"
            type="email"
            autoComplete="off"
            disabled={isDeleting}
            value={typedEmail}
            onChange={(e) => setTypedEmail(e.target.value)}
            placeholder={target.email}
            style={{
              width: "100%",
              minHeight: "38px",
              padding: "8px 10px",
              borderRadius: "6px",
              border: "1px solid #cbd5e1",
              fontSize: "13px",
              color: "#0f172a",
              boxSizing: "border-box",
            }}
          />

          <div
            style={{
              display: "flex",
              justifyContent: "flex-end",
              gap: "10px",
              marginTop: "20px",
            }}
          >
            <button
              type="button"
              disabled={isDeleting}
              onClick={onCancel}
              className="recruiter-filter"
              style={{ minHeight: "36px" }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!isMatch || isDeleting}
              style={{
                minHeight: "36px",
                padding: "0 16px",
                borderRadius: "6px",
                background: !isMatch || isDeleting ? "#fca5a5" : "#dc2626",
                color: "#fff",
                border: 0,
                fontWeight: 700,
                fontSize: "12px",
                cursor: !isMatch || isDeleting ? "not-allowed" : "pointer",
              }}
            >
              {isDeleting ? "Deleting…" : "Confirm Permanent Delete"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
