import React from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";
import { Button, Card } from "@/components/ui";

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  State
> {
  state: State = { hasError: false, message: "" };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error.message || "Unexpected UI error." };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-canvas flex items-center justify-center p-6">
          <Card className="max-w-md w-full p-6 space-y-4">
            <div className="flex items-center gap-2.5 text-ink">
              <AlertTriangle className="w-5 h-5 text-accent shrink-0" />
              <h2 className="font-serif text-lg font-medium">
                Something went wrong
              </h2>
            </div>
            <p className="text-xs text-muted font-mono break-words">
              {this.state.message}
            </p>
            <Button
              size="sm"
              onClick={() => {
                this.setState({ hasError: false, message: "" });
                window.location.reload();
              }}
            >
              <RotateCcw className="w-3.5 h-3.5" /> Reload View
            </Button>
          </Card>
        </div>
      );
    }
    return this.props.children;
  }
}
