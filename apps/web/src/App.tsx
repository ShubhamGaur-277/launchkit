import type { ReactNode } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";
import { AppShell } from "./components/AppShell";
import { Spinner } from "./components/ui";
import { useAuth } from "./lib/auth";
import { AcceptInvite } from "./pages/AcceptInvite";
import { Account } from "./pages/app/Account";
import { Admin } from "./pages/app/Admin";
import { AppIndex } from "./pages/app/AppIndex";
import { Billing } from "./pages/app/Billing";
import { Members } from "./pages/app/Members";
import { MockCheckout } from "./pages/app/MockCheckout";
import { NewOrg } from "./pages/app/NewOrg";
import { OrgSettings } from "./pages/app/OrgSettings";
import { ProjectDetail } from "./pages/app/ProjectDetail";
import { Projects } from "./pages/app/Projects";
import { DevOutbox } from "./pages/DevOutbox";
import { ForgotPassword, Login, ResetPassword, Signup } from "./pages/AuthPages";
import { Landing } from "./pages/Landing";
import { NotFound } from "./pages/NotFound";

function RequireAuth({ children }: { children: ReactNode }) {
  const { me, loading } = useAuth();
  const location = useLocation();
  if (loading) return <div className="center-screen"><Spinner /></div>;
  if (!me) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  return children;
}

function RequireAdmin({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  if (!me?.user.isAdmin) return <NotFound inApp />;
  return children;
}

export function App() {
  return (
    <Routes>
      <Route path="/" element={<Landing />} />
      <Route path="/login" element={<Login />} />
      <Route path="/signup" element={<Signup />} />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password" element={<ResetPassword />} />
      <Route path="/invite/:token" element={<AcceptInvite />} />
      <Route path="/dev/outbox" element={<DevOutbox />} />
      <Route
        path="/app"
        element={
          <RequireAuth>
            <AppShell />
          </RequireAuth>
        }
      >
        <Route index element={<AppIndex />} />
        <Route path="orgs/new" element={<NewOrg />} />
        <Route path="account" element={<Account />} />
        <Route path="admin" element={<RequireAdmin><Admin /></RequireAdmin>} />
        <Route path=":orgId" element={<AppIndex />} />
        <Route path=":orgId/projects" element={<Projects />} />
        <Route path=":orgId/projects/:projectId" element={<ProjectDetail />} />
        <Route path=":orgId/members" element={<Members />} />
        <Route path=":orgId/billing" element={<Billing />} />
        <Route path=":orgId/billing/mock-checkout" element={<MockCheckout />} />
        <Route path=":orgId/settings" element={<OrgSettings />} />
        <Route path="*" element={<NotFound inApp />} />
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
