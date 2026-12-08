import { useEffect, useState } from 'react';
import { GoogleAuthProvider, onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { doc, getDoc } from 'firebase/firestore';
import { NavLink, Navigate, Route, Routes } from 'react-router';
import { auth, db } from '../firebase';
import ImportPage from './ImportPage';
import SubmissionDetail from './SubmissionDetail';
import SubmissionsPage from './SubmissionsPage';
import HurdlesPage from './HurdlesPage';
import JudgesPage from './JudgesPage';
import AssignPage from './AssignPage';
import TrackingPage from './TrackingPage';
import ScoresPage from './ScoresPage';
import JudgeView from './JudgeView';
import ShowcasePage from './ShowcasePage';
import ResultsPage from './ResultsPage';

type Gate = { state: 'loading' } | { state: 'signedOut' } | { state: 'denied'; email: string } | { state: 'ok'; user: User } | { state: 'error'; message: string };

/**
 * Chairs only. Access is decided by the security rules: an account may read
 * config/admins only if its verified Google email is on that list. So a
 * successful read is the check, and the page never holds the list itself.
 */
export default function Admin() {
  const [gate, setGate] = useState<Gate>({ state: 'loading' });

  useEffect(
    () =>
      onAuthStateChanged(auth, async (user) => {
        if (!user) return setGate({ state: 'signedOut' });
        try {
          await getDoc(doc(db, 'config/admins'));
          setGate({ state: 'ok', user });
        } catch (err) {
          const code = (err as { code?: string }).code;
          if (code === 'permission-denied') setGate({ state: 'denied', email: user.email ?? 'this account' });
          else setGate({ state: 'error', message: String(err) });
        }
      }),
    [],
  );

  if (gate.state === 'loading') return <p className="page">Loading…</p>;

  if (gate.state === 'signedOut' || gate.state === 'denied' || gate.state === 'error') {
    return (
      <main className="page narrow">
        <h1>CHI Digital Experience Judging</h1>
        <p>Chairs of the CHI 2027 Digital Experience Competition sign in with Google.</p>
        {gate.state === 'denied' && (
          <p className="notice error" role="alert">
            {gate.email} is not on the chairs' list. Ask the App Chair to add it, or sign in with another account.
          </p>
        )}
        {gate.state === 'error' && (
          <p className="notice error" role="alert">
            Could not check access: {gate.message}
          </p>
        )}
        <p>
          {gate.state === 'signedOut' ? (
            <button className="primary" onClick={() => signInWithPopup(auth, new GoogleAuthProvider())}>
              Sign in with Google
            </button>
          ) : (
            <button onClick={() => signOut(auth)}>Sign out</button>
          )}
        </p>
      </main>
    );
  }

  return (
    <Routes>
      {/* The judge page as judges see it: full page, without the admin bar. */}
      <Route path="submissions/:id/judge-view" element={<JudgeView />} />
      <Route path="*" element={<AdminPages email={gate.user.email} />} />
    </Routes>
  );
}

function AdminPages({ email }: { email: string | null }) {
  return (
    <>
      <header className="bar">
        <strong>CHI Digital Experience Judging</strong>
        <nav>
          <NavLink to="/admin/submissions">Submissions</NavLink>
          <NavLink to="/admin/import">Import</NavLink>
          <NavLink to="/admin/hurdles">Hurdles</NavLink>
          <NavLink to="/admin/judges">Judges</NavLink>
          <NavLink to="/admin/assign">Assign</NavLink>
          <NavLink to="/admin/tracking">Tracking</NavLink>
          <NavLink to="/admin/scores">Scores</NavLink>
          <NavLink to="/admin/results">Results</NavLink>
          <NavLink to="/admin/showcase">Showcase</NavLink>
        </nav>
        <span className="who">
          {email} <button onClick={() => signOut(auth)}>Sign out</button>
        </span>
      </header>
      <main className="page">
        <Routes>
          <Route path="submissions" element={<SubmissionsPage />} />
          <Route path="submissions/:id" element={<SubmissionDetail />} />
          <Route path="import" element={<ImportPage />} />
          <Route path="hurdles" element={<HurdlesPage />} />
          <Route path="judges" element={<JudgesPage />} />
          <Route path="assign" element={<AssignPage />} />
          <Route path="tracking" element={<TrackingPage />} />
          <Route path="scores" element={<ScoresPage />} />
          <Route path="results" element={<ResultsPage />} />
          <Route path="showcase" element={<ShowcasePage />} />
          <Route path="*" element={<Navigate to="submissions" replace />} />
        </Routes>
      </main>
    </>
  );
}
