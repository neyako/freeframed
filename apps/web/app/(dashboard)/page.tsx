"use client";

import * as React from "react";
import useSWRInfinite from "swr/infinite";
import Link from "next/link";
import { Film, MessageSquare, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { ViewSwitcher } from "@/components/affect/view-switcher";
import { useHomeModeStore } from "@/stores/home-mode-store";
import { useRouter } from "next/navigation";
import { useMounted } from "@/hooks/use-mounted";
import { cn, formatAgo } from "@/lib/utils";
import { MediaBadges } from "@/components/projects/asset-card";
import { QuickShare } from "@/components/dashboard/quick-share";
import { ClipTitle } from "@/components/shared/clip-title";
import { EmptyState } from "@/components/shared/empty-state";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Button } from "@/components/ui/button";
import type { AssetResponse } from "@/types";


interface AssetCardProps {
  list: boolean;
  asset: AssetResponse;
  onDelete: (asset: AssetResponse) => Promise<void>;
}

function AssetCard({ asset, onDelete, list }: AssetCardProps) {
  const mounted = useMounted();
  const [imgError, setImgError] = React.useState(false);
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const [deleteError, setDeleteError] = React.useState<string | null>(null);

  function handleDeleteClick(event: React.MouseEvent<HTMLButtonElement>) {
    event.preventDefault();
    event.stopPropagation();
    setDeleteError(null);
    setConfirmOpen(true);
  }

  function handleDialogOpenChange(open: boolean) {
    setConfirmOpen(open);
    if (!open) setDeleteError(null);
  }

  async function handleConfirmDelete() {
    setDeleteError(null);
    try {
      await onDelete(asset);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Unable to delete asset.";
      setDeleteError(message);
      throw error instanceof Error ? error : new Error(message);
    }
  }

  const open = asset.open_comment_count ?? 0;
  return (
    <div className={cn("group relative min-w-0", list && "border-b border-border-secondary py-3")}>
      <Link href={`/projects/${asset.project_id}/assets/${asset.id}`} className={list ? "flex items-center gap-4 pr-10" : "flex h-full flex-col"}>
        <div style={{ viewTransitionName: `asset-${asset.id}` }} className={cn(
          "media-preview relative flex aspect-video items-center justify-center overflow-hidden rounded-lg bg-bg-tertiary text-text-tertiary",
          list ? "w-[88px] shrink-0 rounded-md" : "w-full",
        )}>
          {asset.thumbnail_url && !imgError ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={asset.thumbnail_url}
              alt={asset.name}
              loading="lazy"
              onError={() => setImgError(true)}
              className="h-full w-full object-cover"
            />
          ) : (
            <Film className="h-[15px] w-[15px]" />
          )}
          {!list && <MediaBadges asset={asset} openNotes={0} />}
        </div>
        <div className={cn("min-w-0 flex-1", !list && "flex flex-col justify-between gap-1 pt-2.5")}>
          <p title={asset.name} className="line-clamp-2 text-balance break-words text-sm font-medium tracking-[-0.015em] text-text-primary sm:line-clamp-1"><ClipTitle name={asset.name} /></p>
          <div className={cn("flex items-center gap-1 text-xs tabular-nums text-text-tertiary", list && "mt-1")}>
            {asset.latest_version && <span>v{asset.latest_version.version_number} ·</span>}
            <span>{mounted && formatAgo(asset.updated_at)}</span>
            {open > 0 && <span className="ml-auto flex items-center gap-1 text-text-secondary" title={`${open} open comments`}>
              <MessageSquare size={13} /> {open}
            </span>}
          </div>
        </div>
      </Link>
      <button
        type="button"
        onClick={handleDeleteClick}
        className={cn("absolute right-1.5 flex h-7 w-7 items-center justify-center rounded-md pointer-events-none opacity-0 hover:text-status-error group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100", list ? "top-1/2 -translate-y-1/2 text-text-secondary pointer-coarse:pointer-events-auto pointer-coarse:opacity-100" : "top-1.5 bg-black/70 text-white")}
        aria-label={`Delete ${asset.name}`}
        title={`Delete ${asset.name}`}
      >
        <Trash2 className="h-[15px] w-[15px]" />
      </button>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={handleDialogOpenChange}
        title={`Delete "${asset.name}"?`}
        description={
          deleteError
            ? `Could not delete "${asset.name}": ${deleteError}`
            : "It moves to the project's trash, where you can restore it."
        }
        confirmLabel="Delete asset"
        variant="danger"
        onConfirm={handleConfirmDelete}
      />
    </div>
  );
}

const PAGE_SIZE = 40;

// Each page peeks one item past PAGE_SIZE: if it comes back, there is more.
// The peeked item is never shown; it opens the next page instead.
// Approved assets are done, so they drop out (search still finds them).
function recentKey(page: number, previous: AssetResponse[] | null): string | null {
  if (previous && previous.length <= PAGE_SIZE) return null;
  return `/me/assets?hide_approved=true&skip=${page * PAGE_SIZE}&limit=${PAGE_SIZE + 1}`;
}

interface SectionProps {
  title: string;
  assets: AssetResponse[] | undefined;
  isLoading: boolean;
  emptyTitle: string;
  onDelete: (asset: AssetResponse) => Promise<void>;
  hasMore: boolean;
  loadingMore: boolean;
  onShowMore: () => void;
}

function Section({
  title,
  assets,
  isLoading,
  emptyTitle,
  onDelete,
  hasMore,
  loadingMore,
  onShowMore,
}: SectionProps) {
  const [view, setView] = React.useState<"grid" | "list">("grid");
  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="flex items-baseline gap-2 text-lg font-semibold tracking-tight text-text-primary">
          {title}
          {assets && assets.length > 0 && (
            <span className="tabular-nums text-[12px] font-normal text-text-tertiary">
              {assets.length}
              {hasMore && "+"}
            </span>
          )}
        </h2>
        {!!assets?.length && <ViewSwitcher value={view} onChange={setView} />}
      </div>

      {isLoading ? (
        <p className="text-[13px] text-text-tertiary">Loading…</p>
      ) : !assets || assets.length === 0 ? (
        <EmptyState title={emptyTitle} />
      ) : (
        <div className={view === "grid" ? "media-grid" : undefined}>
          {assets.map((asset) => (
            <AssetCard list={view === "list"} key={asset.id} asset={asset} onDelete={onDelete} />
          ))}
        </div>
      )}

      {hasMore && (
        <Button type="button" variant="secondary" size="sm" onClick={onShowMore} disabled={loadingMore}>
          {loadingMore ? "Loading…" : "Show more"}
        </Button>
      )}
    </section>
  );
}

export default function HomePage() {
  const mounted = useMounted();
  const router = useRouter();
  const homeMode = useHomeModeStore((s) => s.mode);

  // Projects-style home preference: the review feed here is only one of two
  // landing modes (Appearance → Home screen). Hand the route over.
  React.useEffect(() => {
    if (mounted && homeMode === "projects") router.replace("/projects");
  }, [mounted, homeMode, router]);

  const {
    data: recentPages,
    isLoading: loadingRecent,
    mutate: mutateRecentAssets,
    size,
    setSize,
  } = useSWRInfinite<AssetResponse[]>(
    // Everything you can see: for the workspace owner that includes editors' uploads
    recentKey,
    (key: string) => api.get<AssetResponse[]>(key),
  );
  const recentAssets = recentPages?.flatMap((page) => page.slice(0, PAGE_SIZE));
  const hasMore = (recentPages?.at(-1)?.length ?? 0) > PAGE_SIZE;
  const loadingMore = !!recentPages && recentPages.length < size;

  const handleDeleteAsset = React.useCallback(
    async (asset: AssetResponse) => {
      await api.delete<void>(`/assets/${asset.id}`);
      await mutateRecentAssets();
    },
    [mutateRecentAssets],
  );

  return (
    <div className="workspace-body flex flex-col gap-5 sm:gap-8">
      <h1 className="sr-only">Review</h1>
      <QuickShare />

      <Section
        title="In review"
        assets={recentAssets}
        isLoading={loadingRecent}
        emptyTitle="No files waiting for review."
        onDelete={handleDeleteAsset}
        hasMore={hasMore}
        loadingMore={loadingMore}
        onShowMore={() => setSize(size + 1)}
      />
    </div>
  );
}
