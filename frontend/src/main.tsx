import React from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth/AuthContext';
import { Login } from './pages/Login';
import { Gallery } from './pages/Gallery';
import { EditorPage } from './pages/EditorPage';
import './styles.css';

function Protected({ children }: { children: JSX.Element }) {
  const { user, loading } = useAuth();
  const location = useLocation();
  if (loading) return <div className="grid min-h-full place-items-center p-4 text-muted-foreground">Checking session…</div>;
  // Remember the requested page (e.g. a shared document link) so sign-in can return to it.
  return user ? children : <Navigate to="/login" replace state={{ from: location.pathname }} />;
}

// HashRouter keeps deep links working on S3/CloudFront without rewrite rules.
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AuthProvider>
      <HashRouter>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/" element={<Protected><Gallery /></Protected>} />
          <Route path="/doc/:documentId" element={<Protected><EditorPage /></Protected>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </HashRouter>
    </AuthProvider>
  </React.StrictMode>,
);
