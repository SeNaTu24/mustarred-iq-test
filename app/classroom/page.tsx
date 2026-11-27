import type { Metadata } from "next";
import { getActiveClassroomAssessment } from "@/lib/classroom/questions";
import { ClassroomLoginClient } from "./classroom-login-client";

export const metadata: Metadata = {
  title: "Classroom Assessment Portal | Mustarred",
  description: "Sign in to begin or resume your Mustarred Classroom Assessment.",
};

export default function ClassroomLoginPage() {
  const activeAssessment = getActiveClassroomAssessment();
  return (
    <ClassroomLoginClient
      assessmentTitle={activeAssessment.title}
      durationMinutes={activeAssessment.durationMinutes}
    />
  );
}
