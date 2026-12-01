import { Link, useNavigate } from "react-router";
import { useState } from "react";
import { useSession, workspace } from "../../lib/session.tsx";
import { Icon } from "./Icon.tsx";
import styles from "./TopNav.module.css";
export function TopNav() {
  const { user, logout } = useSession(),
    navigate = useNavigate();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function exit() {
    setBusy(true);
    setError("");
    try {
      await logout();
      navigate("/login", { replace: true });
    } catch {
      setError("Could not sign out. Please try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <nav className={styles.nav} aria-label="Main navigation">
        <Link to={user ? workspace(user) : "/login"} className={styles.brand}>
          <span className={styles.mark}>
            <Icon name="layers" />
          </span>
          Quiz Studio
        </Link>
        {user && (
          <div className={styles.links}>
            <Link className={styles.link} to={workspace(user)}>
              {user.role === "TEACHER" ? "Teacher" : "Student"} workspace
            </Link>
            <button className={styles.link} disabled={busy} onClick={exit}>
              Sign out
            </button>
          </div>
        )}
      </nav>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
