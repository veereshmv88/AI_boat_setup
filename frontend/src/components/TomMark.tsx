import { cn } from "@/utils/cn";

export function TomMark({ className = "w-6 h-6" }: { className?: string }) {
  return (
    <img
      src="/tom-icon.png"
      alt="Pikachu"
      className={cn("object-contain select-none", className)}
    />
  );
}
