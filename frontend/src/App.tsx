import React, { useEffect } from "react";
import { Navigate, Route, Routes } from "react-router-dom";
import { applyThemeClass, useAppStore } from "@/stores/authStore";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { AppLayout } from "@/layouts/AppLayout";
import { LoginPage } from "@/pages/LoginPage";
import { DashboardPage } from "@/pages/DashboardPage";
import { ChatPage } from "@/pages/ChatPage";
import { ProjectsPage } from "@/pages/ProjectsPage";
import { ProjectWorkspacePage } from "@/pages/ProjectWorkspacePage";
import { AgentsPage } from "@/pages/AgentsPage";
import { TasksPage } from "@/pages/TasksPage";
import { DocumentsPage } from "@/pages/DocumentsPage";
import { CodeReviewPage } from "@/pages/CodeReviewPage";
import { GitTerminalPage } from "@/pages/GitTerminalPage";
import { UsageAnalyticsPage } from "@/pages/UsageAnalyticsPage";
import { SettingsPage } from "@/pages/SettingsPage";

function Protected({ children }: { children: React.ReactNode }) {
  const token = useAppStore((s) => s.token);
  if (!token) {
    return <Navigate to="/login" replace />;
  }
  return <AppLayout>{children}</AppLayout>;
}

export default function App() {
  const theme = useAppStore((s) => s.theme);
  useEffect(() => {
    applyThemeClass(theme);
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  return (
    <ErrorBoundary>
      <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        path="/"
        element={
          <Protected>
            <ChatPage />
          </Protected>
        }
      />
      <Route
        path="/chat"
        element={
          <Protected>
            <ChatPage />
          </Protected>
        }
      />
      <Route
        path="/dashboard"
        element={
          <Protected>
            <DashboardPage />
          </Protected>
        }
      />
      <Route
        path="/projects"
        element={
          <Protected>
            <ProjectsPage />
          </Protected>
        }
      />
      <Route
        path="/projects/:id"
        element={
          <Protected>
            <ProjectWorkspacePage />
          </Protected>
        }
      />
      <Route
        path="/agents"
        element={
          <Protected>
            <AgentsPage />
          </Protected>
        }
      />
      <Route
        path="/tasks"
        element={
          <Protected>
            <TasksPage />
          </Protected>
        }
      />
      <Route
        path="/documents"
        element={
          <Protected>
            <DocumentsPage />
          </Protected>
        }
      />
      <Route
        path="/review"
        element={
          <Protected>
            <CodeReviewPage />
          </Protected>
        }
      />
      <Route
        path="/git"
        element={
          <Protected>
            <GitTerminalPage />
          </Protected>
        }
      />
      <Route
        path="/usage"
        element={
          <Protected>
            <UsageAnalyticsPage />
          </Protected>
        }
      />
      <Route
        path="/settings"
        element={
          <Protected>
            <SettingsPage />
          </Protected>
        }
      />
      <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </ErrorBoundary>
  );
}
