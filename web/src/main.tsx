import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import './styles.css';

// Separate chunks: judges and teams never download admin code (or SheetJS).
const Admin = lazy(() => import('./admin/Admin'));
const TaskPage = lazy(() => import('./judge/TaskPage'));
const TeamPage = lazy(() => import('./results/TeamPage'));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Suspense fallback={<p className="page">Loading…</p>}>
        <Routes>
          <Route path="/admin/*" element={<Admin />} />
          <Route path="/t/:token" element={<TaskPage />} />
          <Route path="/r/:token" element={<TeamPage />} />
          <Route path="*" element={<Navigate to="/admin" replace />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  </StrictMode>,
);
