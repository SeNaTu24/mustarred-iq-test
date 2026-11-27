"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";

export function RegistrationNotice() {
  const [isRegistrationComplete, setIsRegistrationComplete] = useState(false);

  useEffect(() => {
    let cancelled = false;

    if (
      new URLSearchParams(window.location.search).get("registration") !==
      "complete"
    ) {
      return undefined;
    }

    void (async () => {
      try {
        const { data } = await getSupabaseBrowserClient().auth.getSession();
        if (!cancelled && data.session?.user?.email_confirmed_at) {
          setIsRegistrationComplete(true);
        }
      } catch {
        // Leave notice hidden if session confirmation cannot be verified.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  if (!isRegistrationComplete) {
    return null;
  }

  return (
    <div className="assessment-status-note" role="status">
      <p>
        Your email is confirmed and your candidate account is ready. Review the
        instructions below or return to the{" "}
        <Link href="/start">candidate page</Link> when you are ready to begin.
      </p>
    </div>
  );
}
