import React, { useEffect, useRef, useState } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  FileText,
  LogOut,
  Menu,
  Moon,
  MoreVertical,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Pin,
  Plus,
  Search,
  Settings,
  SquarePen,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { apiRequest } from "@/services/api";
import { useAppStore } from "@/stores/authStore";
import type { Conversation } from "@/types";
import { TomMark } from "@/components/TomMark";
import { cn } from "@/utils/cn";

const NAV_ITEMS = [
  { to: "/chat", label: "New Chat", icon: Plus },
  { to: "/documents", label: "Documents", icon: FileText },
  { to: "/settings", label: "Settings", icon: Settings },
];

export function AppLayout({ children }: { children: React.ReactNode }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [chatMenu, setChatMenu] = useState<{
    conv: Conversation;
    x: number;
    y: number;
  } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Conversation | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const queryClient = useQueryClient();
  const { user, clearAuth, activeProjectId, theme, toggleTheme } = useAppStore();
  const navigate = useNavigate();
  const location = useLocation();

  const trimmedSearch = searchQuery.trim();
  const { data: conversations = [] } = useQuery({
    queryKey: ["conversations", activeProjectId, trimmedSearch],
    queryFn: () => {
      const params = new URLSearchParams();
      if (activeProjectId) params.set("project_id", String(activeProjectId));
      if (trimmedSearch) params.set("q", trimmedSearch);
      const qs = params.toString();
      return apiRequest<Conversation[]>(qs ? `/api/conversations?${qs}` : "/api/conversations");
    },
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCollapsed(false);
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleLogout = () => {
    clearAuth();
    navigate("/login");
  };

  const initials = (user?.full_name || user?.username || "T")
    .split(" ")
    .map((part) => part[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  const isChatRoute = location.pathname === "/" || location.pathname === "/chat";

  const activeConvId = (() => {
    const params = new URLSearchParams(location.search);
    const id = params.get("conversation");
    return id ? Number(id) : null;
  })();
  const activeConversation = activeConvId
    ? conversations.find((c) => c.id === activeConvId)
    : undefined;
  const mobileTitle =
    location.pathname === "/documents"
      ? "Documents"
      : location.pathname === "/settings"
        ? "Settings"
        : activeConversation?.title || "Pikachu";

  const handleStartRename = (conv: Conversation) => {
    setRenamingId(conv.id);
    setRenameDraft(conv.title);
  };

  const handleSaveRename = async (convId: number) => {
    const trimmed = renameDraft.trim();
    if (!trimmed) {
      setRenamingId(null);
      return;
    }
    try {
      await apiRequest(`/api/conversations/${convId}`, {
        method: "PATCH",
        body: JSON.stringify({ title: trimmed }),
      });
      queryClient.invalidateQueries({ queryKey: ["conversations"] });
    } finally {
      setRenamingId(null);
    }
  };

  const handleTogglePin = async (conv: Conversation) => {
    await apiRequest(`/api/conversations/${conv.id}`, {
      method: "PATCH",
      body: JSON.stringify({ is_pinned: !conv.is_pinned }),
    });
    queryClient.invalidateQueries({ queryKey: ["conversations"] });
  };

  useEffect(() => {
    if (!chatMenu) return;
    const close = () => setChatMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setChatMenu(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [chatMenu]);

  const handleConfirmDeleteChat = async () => {
    if (!deleteTarget) return;
    const targetId = deleteTarget.id;
    setDeleteTarget(null);
    await apiRequest(`/api/conversations/${targetId}`, { method: "DELETE" });
    queryClient.invalidateQueries({ queryKey: ["conversations"] });
    if (activeConvId === targetId) {
      navigate("/chat");
    }
  };

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const startLongPress = (conv: Conversation, x = 24, y = 220) => {
    clearLongPress();
    longPressTimerRef.current = window.setTimeout(() => {
      setChatMenu({
        conv,
        x: Math.min(x, window.innerWidth - 180),
        y: Math.min(y, window.innerHeight - 150),
      });
    }, 500);
  };

  const filteredConversations = [...conversations].sort(
    (a, b) => (a.is_pinned ? 0 : 1) - (b.is_pinned ? 0 : 1)
  );

  const sidebarContent = (isMobile = false) => {
    const isCompact = collapsed && !isMobile;
    return (
      <div
        className={cn(
          "flex flex-col h-full bg-sidebar border-r border-border transition-all duration-200",
          isCompact ? "w-[60px]" : "w-[260px]"
        )}
      >
        {/* Brand Header + Back/Forward + Collapse Toggle (Claude Desktop style) */}
        <div className="px-3 py-3 flex items-center justify-between gap-1">
          {!isCompact && (
            <div className="flex items-center gap-1">
              {!isMobile && (
                <button
                  type="button"
                  onClick={() => setCollapsed((v) => !v)}
                  title="Collapse sidebar"
                  className="p-1.5 rounded-lg text-muted hover:bg-subtle hover:text-ink transition-colors"
                >
                  <PanelLeftClose className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={() => navigate("/")}
                className="flex items-center gap-1.5 px-1 text-left"
              >
                <TomMark className="w-5 h-5 shrink-0" />
                <span className="font-serif text-[17px] font-medium tracking-tight text-ink">
                  Pikachu
                </span>
              </button>
            </div>
          )}
          {isCompact && (
            <button
              type="button"
              onClick={() => navigate("/")}
              title="Pikachu"
              className="mx-auto"
            >
              <TomMark className="w-6 h-6" />
            </button>
          )}

          {!isMobile ? (
            <div className={cn("flex items-center gap-0.5", isCompact && "hidden")}>
              <button
                type="button"
                onClick={toggleTheme}
                title={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"}
                className="p-1.5 rounded-lg text-muted hover:bg-subtle hover:text-ink transition-colors"
              >
                {theme === "dark" ? (
                  <Sun className="w-3.5 h-3.5 text-accent" />
                ) : (
                  <Moon className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              className="p-1.5 rounded-lg text-muted hover:bg-subtle"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {isCompact && !isMobile && (
          <div className="px-2 pb-2 flex justify-center">
            <button
              type="button"
              onClick={() => setCollapsed(false)}
              title="Expand sidebar"
              className="p-1.5 rounded-lg text-muted hover:bg-subtle hover:text-ink"
            >
              <PanelLeftOpen className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Primary Claude-style Navigation */}
        <nav className="px-2.5 space-y-0.5">
          {NAV_ITEMS.map(({ to, label, icon: Icon }) => {
            return (
              <NavLink
                key={to}
                to={to}
                onClick={() => setMobileOpen(false)}
                title={isCompact ? label : undefined}
                className={({ isActive }) =>
                  cn(
                    "flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-[13px] transition-colors",
                    isActive
                      ? "bg-subtle text-ink font-medium"
                      : "text-ink/80 hover:bg-subtle/70 hover:text-ink"
                  )
                }
              >
                <Icon className="w-4 h-4 shrink-0 text-muted" />
                {!isCompact && <span className="truncate">{label}</span>}
              </NavLink>
            );
          })}
          {!isCompact && (
            <div>
              <button
                type="button"
                onClick={() => setSearchOpen((v) => !v)}
                className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-[13px] text-ink/75 hover:bg-subtle/70 hover:text-ink transition-colors"
              >
                <Search className="w-4 h-4 shrink-0 text-muted" />
                <span>Search</span>
              </button>
              {searchOpen && (
                <div className="px-1 pt-1.5 pb-1">
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search chats & messages (Ctrl+K)..."
                    autoFocus
                    className="w-full rounded-lg border border-border bg-surface px-2.5 py-1 text-xs text-ink placeholder:text-muted focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                </div>
              )}
            </div>
          )}
        </nav>

        {/* Claude-style Recents Conversation History */}
        {!isCompact && (
          <div className="mt-4 flex-1 flex flex-col min-h-0 px-2.5">
            <div className="px-2.5 pb-1.5 text-[11px] font-medium text-muted tracking-wide">
              Recents
            </div>
            <div className="flex-1 overflow-y-auto space-y-0.5 pr-1">
              {filteredConversations.length === 0 ? (
                <div className="px-2.5 py-2 text-xs text-muted/75">
                  {searchQuery ? "No matching chats" : "No chats yet"}
                </div>
              ) : (
                filteredConversations.slice(0, 30).map((c) =>
                  renamingId === c.id ? (
                    <div key={c.id} className="flex items-center gap-1 px-1.5 py-1">
                      <input
                        type="text"
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            void handleSaveRename(c.id);
                          } else if (e.key === "Escape") {
                            setRenamingId(null);
                          }
                        }}
                        autoFocus
                        className="flex-1 min-w-0 rounded-md border border-accent bg-surface px-2 py-1 text-xs text-ink focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => void handleSaveRename(c.id)}
                        title="Save title"
                        className="p-1 rounded text-accent hover:bg-subtle"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setRenamingId(null)}
                        title="Cancel"
                        className="p-1 rounded text-muted hover:bg-subtle"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ) : (
                    <div
                      key={c.id}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        setChatMenu({
                          conv: c,
                          x: Math.min(e.clientX, window.innerWidth - 180),
                          y: Math.min(e.clientY, window.innerHeight - 150),
                        });
                      }}
                      onTouchStart={(e) => {
                        const t = e.touches[0];
                        startLongPress(c, t?.clientX ?? 24, t?.clientY ?? 220);
                      }}
                      onTouchEnd={clearLongPress}
                      onTouchMove={clearLongPress}
                      onMouseDown={(e) => {
                        if (e.button === 0) startLongPress(c, e.clientX, e.clientY);
                      }}
                      onMouseUp={clearLongPress}
                      onMouseLeave={clearLongPress}
                      className={cn(
                        "group w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-left text-[12.5px] transition-colors select-none",
                        location.search.includes(`conversation=${c.id}`)
                          ? "bg-subtle text-ink font-medium"
                          : "text-ink/75 hover:bg-subtle/70 hover:text-ink"
                      )}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setMobileOpen(false);
                          navigate(`/chat?conversation=${c.id}`);
                        }}
                        className="flex-1 min-w-0 flex items-center gap-2.5 text-left"
                      >
                        <span
                          className={cn(
                            "w-1.5 h-1.5 rounded-full shrink-0",
                            c.is_pinned ? "bg-accent" : "bg-muted/50"
                          )}
                        />
                        <span className="truncate">{c.title}</span>
                      </button>
                    </div>
                  )
                )
              )}
            </div>
          </div>
        )}

        {isCompact && <div className="flex-1" />}

        {/* Bottom User Profile Pill */}
        <div className="p-2.5 border-t border-border/80">

          <div
            className={cn(
              "flex items-center gap-2.5 px-2 py-1.5 rounded-lg hover:bg-subtle/70 transition-colors",
              isCompact && "justify-center px-0"
            )}
          >
            <div className="w-7 h-7 rounded-full bg-ink text-canvas text-[11px] font-semibold flex items-center justify-center shrink-0">
              {initials}
            </div>
            {!isCompact && (
              <>
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-medium text-ink truncate">
                    {user?.full_name || user?.username}
                  </div>
                  <div className="text-[10.5px] text-muted truncate">
                    Pikachu
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleLogout}
                  title="Sign out"
                  className="p-1.5 rounded-lg text-muted hover:bg-subtle hover:text-ink"
                >
                  <LogOut className="w-3.5 h-3.5" />
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="h-screen flex bg-canvas overflow-hidden">
      <aside className="hidden lg:block shrink-0 h-full">{sidebarContent(false)}</aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div className="relative z-50 h-full">{sidebarContent(true)}</div>
          <div
            className="flex-1 bg-black/25"
            onClick={() => setMobileOpen(false)}
          />
        </div>
      )}

      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        <header className="lg:hidden h-14 px-3 bg-canvas flex items-center justify-between gap-2 shrink-0 relative z-20">
          <button
            type="button"
            onClick={() => setMobileOpen(true)}
            aria-label="Open menu"
            className="w-9 h-9 rounded-full bg-subtle/80 flex items-center justify-center text-ink hover:bg-subtle shrink-0"
          >
            <Menu className="w-4 h-4" />
          </button>

          <div className="flex-1 min-w-0 px-1 text-center">
            <span className="text-[15px] font-medium text-ink truncate block">
              {mobileTitle}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                navigate("/chat");
              }}
              aria-label="New chat"
              title="New chat"
              className="w-9 h-9 rounded-full bg-subtle/80 flex items-center justify-center text-ink hover:bg-subtle"
            >
              <SquarePen className="w-4 h-4" />
            </button>
            <div className="relative">
              <button
                type="button"
                onClick={() => setMobileMenuOpen((v) => !v)}
                aria-label="More options"
                className="w-9 h-9 rounded-full bg-subtle/80 flex items-center justify-center text-ink hover:bg-subtle"
              >
                <MoreVertical className="w-4 h-4" />
              </button>
              {mobileMenuOpen && (
                <div className="absolute right-0 mt-2 w-44 rounded-xl border border-border bg-surface shadow-lg py-1.5 z-50 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      toggleTheme();
                      setMobileMenuOpen(false);
                    }}
                    className="w-full px-3 py-2 text-left text-ink hover:bg-subtle flex items-center gap-2"
                  >
                    {theme === "dark" ? <Sun className="w-3.5 h-3.5 text-accent" /> : <Moon className="w-3.5 h-3.5" />}
                    {theme === "dark" ? "Light mode" : "Dark mode"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      navigate("/documents");
                    }}
                    className="w-full px-3 py-2 text-left text-ink hover:bg-subtle flex items-center gap-2"
                  >
                    <FileText className="w-3.5 h-3.5 text-muted" /> Documents
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      navigate("/settings");
                    }}
                    className="w-full px-3 py-2 text-left text-ink hover:bg-subtle flex items-center gap-2"
                  >
                    <Settings className="w-3.5 h-3.5 text-muted" /> API Keys &amp; Limits
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        <main
          className={cn(
            "flex-1 min-h-0",
            isChatRoute
              ? "overflow-hidden"
              : "overflow-y-auto p-5 md:p-8 max-w-[1320px] w-full mx-auto"
          )}
        >
          {children}
        </main>
      </div>

      {chatMenu && (
        <div
          style={{ left: chatMenu.x, top: chatMenu.y }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-40 rounded-xl border border-border bg-surface shadow-lg py-1 text-xs text-ink"
        >
          <button
            type="button"
            onClick={() => {
              const conv = chatMenu.conv;
              setChatMenu(null);
              void handleTogglePin(conv);
            }}
            className="w-full px-3 py-2 text-left hover:bg-subtle flex items-center gap-2"
          >
            <Pin className="w-3.5 h-3.5 text-muted" />
            <span>{chatMenu.conv.is_pinned ? "Unpin" : "Pin"}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const conv = chatMenu.conv;
              setChatMenu(null);
              handleStartRename(conv);
            }}
            className="w-full px-3 py-2 text-left hover:bg-subtle flex items-center gap-2"
          >
            <Pencil className="w-3.5 h-3.5 text-muted" />
            <span>Rename</span>
          </button>
          <button
            type="button"
            onClick={() => {
              const conv = chatMenu.conv;
              setChatMenu(null);
              setDeleteTarget(conv);
            }}
            className="w-full px-3 py-2 text-left hover:bg-subtle flex items-center gap-2 text-red-500"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Delete</span>
          </button>
        </div>
      )}

      {deleteTarget && (
        <div
          onClick={() => setDeleteTarget(null)}
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border border-border bg-surface p-5 shadow-xl space-y-4"
          >
            <div className="space-y-1">
              <h3 className="text-sm font-semibold text-ink">Delete chat?</h3>
              <p className="text-xs text-muted">
                Are you sure you want to delete &ldquo;{deleteTarget.title}&rdquo;? This cannot be undone.
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-3 py-1.5 rounded-lg border border-border text-xs text-ink hover:bg-subtle"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmDeleteChat()}
                className="px-3 py-1.5 rounded-lg bg-red-600 text-white text-xs font-medium hover:bg-red-700"
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
