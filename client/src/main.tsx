import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  createBrowserRouter,
  createRoutesFromElements,
  Navigate,
  Outlet,
  Route,
  RouterProvider,
} from "react-router";
import "@fontsource/source-serif-4/latin-500.css";
import "@fontsource/figtree/latin-400.css";
import "@fontsource/figtree/latin-500.css";
import "@fontsource/figtree/latin-600.css";
import { PageShell, ButtonLink } from "./components/ui/index.ts";
import { LoginPage } from "./pages/LoginPage.tsx";
import { RoleGate, SessionProvider } from "./lib/session.tsx";
import {
  TeacherWorkspace,
  TeacherResultPage,
  JoinPage,
} from "./pages/Workspace.tsx";
import { ResultsPage } from "./pages/student/ResultsPage.tsx";
import { TeacherPage } from "./pages/teacher/TeacherPage.tsx";
import { StudentPage } from "./pages/student/StudentPage.tsx";
import { StudentQuizPage } from "./pages/student/StudentQuizPage.tsx";
import { UiPreviewPage } from "./pages/UiPreviewPage.tsx";
import "./styles/tokens.css";
import "./styles/global.css";

// A data router is required for useBlocker, which guards unsaved work on the teacher page.
const router = createBrowserRouter(
  createRoutesFromElements(
    <Route
      element={
        <SessionProvider>
          <PageShell>
            <Outlet />
          </PageShell>
        </SessionProvider>
      }
    >
      <Route path="/" element={<Navigate to="/login" replace />} />
      <Route path="/login" element={<LoginPage />} />
      <Route element={<RoleGate role="TEACHER" />}>
        <Route path="/teacher" element={<TeacherWorkspace />} />
        <Route path="/teacher/new" element={<TeacherPage />} />
        <Route path="/teacher/quizzes/:quizId" element={<TeacherPage />} />
        <Route
          path="/teacher/quizzes/:quizId/results"
          element={<TeacherResultPage />}
        />
      </Route>
      <Route element={<RoleGate role="STUDENT" />}>
        <Route path="/student" element={<StudentPage />} />
        <Route path="/join/:code" element={<JoinPage />} />
        <Route path="/student/quizzes/:quizId" element={<StudentQuizPage />} />
        <Route
          path="/student/results/:submissionId"
          element={<ResultsPage />}
        />
      </Route>
      {import.meta.env.DEV && (
        <Route path="/ui-preview" element={<UiPreviewPage />} />
      )}
      <Route
        path="*"
        element={
          <>
            <h1>That page is still a mystery.</h1>
            <p>Let’s find our way back.</p>
            <ButtonLink to="/">Back to home</ButtonLink>
          </>
        }
      />
    </Route>,
  ),
);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
