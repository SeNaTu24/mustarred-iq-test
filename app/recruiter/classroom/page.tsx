import type { Metadata } from "next";
import { RecruiterClassroom } from "./recruiter-classroom";

export const metadata: Metadata = {
  title: "Classroom Assessments | Recruiter | Mustarred",
  description: "Manage classroom assessment cohorts, participant assignments, and submissions.",
};

export default function RecruiterClassroomPage() {
  return <RecruiterClassroom />;
}
