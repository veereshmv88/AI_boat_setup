import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Moon, Sun } from "lucide-react";
import { apiRequest, getApiBaseUrl, setApiBaseUrl } from "@/services/api";
import { useAppStore } from "@/stores/authStore";
import type { User } from "@/types";
import { Button, Card, Input } from "@/components/ui";
import { TomMark } from "@/components/TomMark";

export function LoginPage() {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [usernameOrEmail, setUsernameOrEmail] = useState("");
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [fullName, setFullName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [showServerUrl, setShowServerUrl] = useState(() => Boolean(getApiBaseUrl()));
  const [serverUrl, setServerUrl] = useState(() => getApiBaseUrl());

  const setAuth = useAppStore((s) => s.setAuth);
  const { theme, toggleTheme } = useAppStore();
  const navigate = useNavigate();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      if (mode === "login") {
        const res = await apiRequest<{ access_token: string; user: User }>(
          "/api/auth/login",
          {
            method: "POST",
            body: JSON.stringify({
              username_or_email: usernameOrEmail,
              password,
            }),
          }
        );
        setAuth(res.access_token, res.user);
        navigate("/");
      } else {
        const res = await apiRequest<{ access_token: string; user: User }>(
          "/api/auth/register",
          {
            method: "POST",
            body: JSON.stringify({
              email,
              username,
              full_name: fullName,
              password,
            }),
          }
        );
        setAuth(res.access_token, res.user);
        navigate("/");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-canvas flex flex-col items-center justify-center p-4 relative">
      <button
        type="button"
        onClick={toggleTheme}
        className="absolute top-4 right-4 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-surface text-xs text-muted hover:text-ink"
      >
        {theme === "dark" ? <Sun className="w-3.5 h-3.5 text-accent" /> : <Moon className="w-3.5 h-3.5" />}
        {theme === "dark" ? "Light" : "Dark"}
      </button>
      <div className="w-full max-w-[420px] space-y-6">
        <div className="flex flex-col items-center text-center space-y-2.5">
          <TomMark className="w-12 h-12" />
          <h1 className="font-serif text-3xl font-normal text-ink tracking-tight">
            Meet Pikachu
          </h1>
          <p className="text-sm text-muted">
            Your AI assistant for writing, analysis, coding, and documents
          </p>
        </div>

        <Card className="p-6 space-y-5 shadow-composer rounded-2xl">
          <div className="flex border-b border-border text-sm">
            <button
              type="button"
              onClick={() => {
                setMode("login");
                setError("");
              }}
              className={`pb-2.5 px-3 font-medium border-b-2 transition-colors ${
                mode === "login"
                  ? "border-accent text-ink"
                  : "border-transparent text-muted hover:text-ink"
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode("register");
                setError("");
              }}
              className={`pb-2.5 px-3 font-medium border-b-2 transition-colors ${
                mode === "register"
                  ? "border-accent text-ink"
                  : "border-transparent text-muted hover:text-ink"
              }`}
            >
              Create Account
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-3.5">
            {mode === "register" ? (
              <>
                <div>
                  <label className="block text-xs font-medium text-ink/80 mb-1">
                    Email
                  </label>
                  <Input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="engineer@local.dev"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink/80 mb-1">
                    Username
                  </label>
                  <Input
                    required
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    placeholder="developer"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-ink/80 mb-1">
                    Full Name
                  </label>
                  <Input
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="Principal Engineer"
                  />
                </div>
              </>
            ) : (
              <div>
                <label className="block text-xs font-medium text-ink/80 mb-1">
                  Username or Email
                </label>
                <Input
                  required
                  value={usernameOrEmail}
                  onChange={(e) => setUsernameOrEmail(e.target.value)}
                  placeholder="username or email"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-ink/80 mb-1">
                Password
              </label>
              <Input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
              />
            </div>

            {error && (
              <div className="p-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300">
                {error}
              </div>
            )}

            <Button type="submit" className="w-full" disabled={loading}>
              {loading
                ? "Please wait..."
                : mode === "login"
                  ? "Continue to Pikachu"
                  : "Create Local Account"}
            </Button>

            <div className="pt-1 text-center">
              <button
                type="button"
                onClick={() => setShowServerUrl((v) => !v)}
                className="text-[11px] text-muted hover:text-ink underline-offset-2 hover:underline"
              >
                {showServerUrl ? "Hide Server URL" : "Connect from Mobile / Remote Server"}
              </button>
              {showServerUrl && (
                <div className="mt-2 text-left">
                  <label className="block text-[11px] font-medium text-ink/80 mb-1">
                    Pikachu Backend URL (for Android / remote access)
                  </label>
                  <Input
                    value={serverUrl}
                    onChange={(e) => {
                      setServerUrl(e.target.value);
                      setApiBaseUrl(e.target.value);
                    }}
                    placeholder="http://192.168.1.10:8000"
                  />
                </div>
              )}
            </div>
          </form>
        </Card>
      </div>
    </div>
  );
}
