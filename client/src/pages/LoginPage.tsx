import { useState, type FormEvent } from "react";
import { Navigate, useLocation } from "react-router";
import { Button, Card, TextInput } from "../components/ui/index.ts";
import { useSession, workspace } from "../lib/session.tsx";
import { ApiFetchError } from "../lib/apiFetch.ts";

export function LoginPage() {
  const { user, login } = useSession();
  const location = useLocation();
  const [email, setEmail] = useState(""),
    [password, setPassword] = useState("");
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  if (user) {
    const next = location.state?.returnTo;
    const destination =
      typeof next === "string" && /^\/(join|student|teacher)(\/|$)/.test(next)
        ? next
        : workspace(user);
    return <Navigate to={destination} replace />;
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await login(email.trim(), password);
    } catch (err) {
      setError(
        err instanceof ApiFetchError && err.status === 401
          ? "The email or password is incorrect."
          : "Sign-in failed. Refresh the page and try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="loginLayout">
      <header className="pageIntro">
        <h1>Sign in to your classroom.</h1>
        <p>
          Create quizzes, review your scores, and get feedback on the questions
          you missed.
        </p>
      </header>
      <Card>
        <form className="flow" onSubmit={submit}>
          <h2>Sign in</h2>
          <TextInput
            label="Email"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
          <TextInput
            label="Password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
          {error && (
            <p role="alert" className="errorLine">
              {error}
            </p>
          )}
          <Button type="submit" loading={busy} loadingLabel="Signing in…">
            Sign in
          </Button>
        </form>
      </Card>
    </div>
  );
}
