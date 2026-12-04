import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import App from "./App";
import { MarkdownRenderer } from "./components/MarkdownRenderer";
import { useAppStore } from "./stores/authStore";

describe("Hackathon AI Frontend", () => {
  it("renders login screen when unauthenticated", () => {
    localStorage.clear();
    useAppStore.setState({ token: null, user: null });
    const qc = new QueryClient();
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );
    expect(screen.getByText("Meet TOM AI")).toBeInTheDocument();
    expect(screen.getAllByText("Sign In").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Create Account")).toBeInTheDocument();
  });

  it("renders main engineering sidebar when authenticated", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        text: async () => "[]",
      }))
    );
    useAppStore.setState({
      token: "test-token",
      user: {
        id: 1,
        email: "dev@local.test",
        username: "dev",
        full_name: "Developer",
        is_active: true,
        created_at: new Date().toISOString(),
      },
    });
    const qc = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>
    );

    expect(screen.getByRole("link", { name: "New Chat" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Dashboard" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Projects" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "AI Agents" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Tasks" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Documents" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Code Review" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Git Activity" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "AI Usage" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Settings" })).toBeInTheDocument();
    const themeBtns = screen.getAllByRole("button", { name: /Dark mode|Light mode/i });
    expect(themeBtns.length).toBeGreaterThanOrEqual(1);
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    fireEvent.click(themeBtns[0]);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    vi.unstubAllGlobals();
  });

  it("falls back cleanly without Mermaid DOM bombs on invalid diagram syntax", async () => {
    render(
      <MarkdownRenderer content={"```mermaid\nflowchart TD\nA[Broken (Syntax\n```"} />
    );
    await waitFor(
      () => {
        expect(screen.getByText(/mermaid · syntax fallback/i)).toBeInTheDocument();
      },
      { timeout: 1500 }
    );
    expect(document.body.textContent).not.toContain("Syntax error in text");
  });
});
