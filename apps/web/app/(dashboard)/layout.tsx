"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { usePathname } from "next/navigation";
import { useAuthStore } from "@/stores/auth-store";
import { useKeyboardViewport } from "@/hooks/use-keyboard-viewport";
import { Header } from "@/components/layout/header";
import { MobileNav } from "@/components/layout/mobile-nav";
import { UploadsPanel } from "@/components/layout/uploads-panel";
import { UploadSSEBridge } from "@/components/layout/upload-sse-bridge";

const CommandPalette = dynamic(
  () => import("@/components/layout/command-palette").then((m) => m.CommandPalette),
  { ssr: false },
);

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [commandOpen, setCommandOpen] = React.useState(false);
  const fetchUser = useAuthStore((s) => s.fetchUser);

  const isAssetViewer = /\/projects\/[^/]+\/assets\/[^/]+/.test(pathname);
  useKeyboardViewport(isAssetViewer);

  React.useEffect(() => {
    fetchUser();
  }, [fetchUser]);

  // Global keyboard shortcut for command palette
  React.useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setCommandOpen((prev) => !prev);
      }
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, []);

  return (
    <div className="keyboard-fit flex overflow-hidden bg-bg-primary">
      <main className="flex flex-1 flex-col overflow-hidden">
        {!isAssetViewer && <Header onSearchOpen={() => setCommandOpen(true)} />}

        <div className="relative flex-1 overflow-y-auto">
          <div className="flex min-h-full flex-col">{children}</div>
        </div>
        {!isAssetViewer && <MobileNav onSearchOpen={() => setCommandOpen(true)} />}
      </main>

      <UploadsPanel />
      <UploadSSEBridge />
      <CommandPalette open={commandOpen} onOpenChange={setCommandOpen} />
    </div>
  );
}
