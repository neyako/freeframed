"use client";

import * as React from "react";
import useSWRInfinite from "swr/infinite";
import Link from "next/link";
import { Film, Image as ImageIcon, Music, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { mediaAspect } from "@/lib/aspect";
import { openClip, wallArrived } from "@/lib/clip-transition";
import { useHomeModeStore } from "@/stores/home-mode-store";
import { useUploadStore } from "@/stores/upload-store";
import { useRouter } from "next/navigation";
import { useMounted } from "@/hooks/use-mounted";
import { formatAgo, formatTime } from "@/lib/utils";
import { assetDuration } from "@/components/projects/asset-card";
import { QuickShare } from "@/components/dashboard/quick-share";
import { ClipTitle } from "@/components/shared/clip-title";
import { EmptyState } from "@/components/shared/empty-state";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Button } from "@/components/ui/button";
import { ProgressTrack } from "@/components/ui/progress";
import type { AssetResponse } from "@/types";

const PORTRAIT = 9 / 16;
const STALE_AFTER = 60_000;
const PROCESSING_POLL = 5_000;

const typeIcons = { video: Film, audio: Music, image: ImageIcon };

function isPending(asset: AssetResponse): boolean {
  const status = asset.latest_version?.processing_status;
  return status === "uploading" || status === "processing";
}

interface ClipTileProps {
  asset: AssetResponse;
  onDelete: (asset: AssetResponse) => Promise<void>;
}

function ClipTile({ asset, onDelete }: ClipTileProps) {
  const mounted = useMounted();
  const router = useRouter();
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
  const aspect = mediaAspect(asset, PORTRAIT);
  const TypeIcon = typeIcons[asset.asset_type];
  const pending = isPending(asset);
  const failed = asset.latest_version?.processing_status === "failed";
  const progress = useUploadStore((s) =>
    s.files.find((f) => f.assetId === asset.id && f.status === "processing")?.processingProgress,
  );
  const runtime = assetDuration(asset);
  const href = `/projects/${asset.project_id}/assets/${asset.id}`;

  function handleOpen(event: React.MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openClip(asset, () => router.push(href));
  }

  return (
    <div
      className="wall-tile group"
      data-wide={aspect > 1 || undefined}
      style={{ "--aspect": aspect } as React.CSSProperties}
    >
      <Link
        href={href}
        prefetch
        onClick={handleOpen}
        data-clip={asset.id}
        className="media-preview absolute inset-0 flex items-center justify-center overflow-hidden rounded-[inherit] bg-bg-tertiary text-text-tertiary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-text-primary"
      >
        {asset.thumbnail_url && !imgError ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={asset.thumbnail_url}
            alt=""
            draggable={false}
            loading="lazy"
            onError={() => setImgError(true)}
            className={pending ? "h-full w-full object-cover opacity-30" : "h-full w-full object-cover"}
          />
        ) : (
          <TypeIcon className="h-[18px] w-[18px]" />
        )}
        {open > 0 && (
          <span
            title={`${open} open ${open === 1 ? "comment" : "comments"}`}
            className="absolute left-0 top-0 grid h-7 min-w-7 place-items-center rounded-br-md bg-accent px-2 text-[13px] font-bold tabular-nums text-black"
          >
            {open}
          </span>
        )}
        <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-2.5 pb-2.5 pt-14 text-white">
          <span title={asset.name} className="line-clamp-2 break-words text-[13px] font-semibold leading-tight"><ClipTitle name={asset.name} /></span>
          <span className="mt-1 flex justify-between gap-1 whitespace-nowrap text-[11.5px] tabular-nums text-white/80">
            {pending ? (
              <span>Processing{progress ? ` ${progress}%` : ""}</span>
            ) : failed ? (
              <span className="text-status-error">Processing failed</span>
            ) : (
              <>
                <span>{asset.latest_version && `v${asset.latest_version.version_number}`}{mounted && ` · ${formatAgo(asset.updated_at)}`}</span>
                {runtime !== null && <span>{formatTime(runtime)}</span>}
              </>
            )}
          </span>
          {pending && !!progress && <span className="mt-1.5 block"><ProgressTrack value={progress} /></span>}
        </span>
      </Link>
      <button
        type="button"
        onClick={handleDeleteClick}
        className="absolute right-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-md bg-black/70 text-white pointer-events-none opacity-0 hover:text-status-error group-hover:pointer-events-auto group-hover:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100"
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

const PLACEHOLDERS = Array.from({ length: 11 }, (_, n) => n);

let fetchedAt = Date.now();

async function fetchRecent(key: string): Promise<AssetResponse[]> {
  const assets = await api.get<AssetResponse[]>(key);
  fetchedAt = Date.now();
  return assets;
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
    error,
    isLoading,
    isValidating,
    mutate: mutateRecentAssets,
    size,
    setSize,
  } = useSWRInfinite<AssetResponse[]>(recentKey, fetchRecent, {
    refreshInterval: (pages?: AssetResponse[][]) =>
      pages?.some((page) => page.some(isPending)) ? PROCESSING_POLL : 0,
  });
  const recentAssets = recentPages?.flatMap((page) => page.slice(0, PAGE_SIZE));
  const hasMore = (recentPages?.at(-1)?.length ?? 0) > PAGE_SIZE;
  const loadingMore = !!recentPages && recentPages.length < size;
  const stale = isValidating && Date.now() - fetchedAt > STALE_AFTER;

  React.useLayoutEffect(() => {
    if (recentPages) wallArrived();
  }, [recentPages]);

  const uploads = useUploadStore((s) =>
    s.files
      .filter((f) => f.status === "processing" || f.status === "complete")
      .map((f) => `${f.id}:${f.status}`)
      .join(),
  );
  const seenUploads = React.useRef(uploads);
  React.useEffect(() => {
    if (seenUploads.current === uploads) return;
    seenUploads.current = uploads;
    void mutateRecentAssets();
  }, [uploads, mutateRecentAssets]);

  const handleDeleteAsset = React.useCallback(
    async (asset: AssetResponse) => {
      await api.delete<void>(`/assets/${asset.id}`);
      await mutateRecentAssets();
    },
    [mutateRecentAssets],
  );

  const age = formatAgo(new Date(fetchedAt).toISOString());
  const problem = error instanceof TypeError ? "Server unreachable." : "Couldn't load your clips.";

  return (
    <>
      <div className="workspace-body flex flex-col gap-4">
        <h1 className="sr-only">Review</h1>
        <div className="wall" aria-busy={isLoading}>
          <QuickShare disabled={!!error} />
          {recentAssets?.map((asset) => (
            <ClipTile key={asset.id} asset={asset} onDelete={handleDeleteAsset} />
          ))}
          {isLoading && !error && PLACEHOLDERS.map((n) => <div key={n} className="wall-tile bg-bg-tertiary" />)}
        </div>

        {!recentAssets && error && (
          <EmptyState title={problem} action={{ label: "Retry", onClick: () => void mutateRecentAssets() }} />
        )}
        {recentAssets?.length === 0 && <EmptyState title="No clips waiting for review." />}

        {hasMore && (
          <Button type="button" variant="secondary" size="sm" className="self-start" onClick={() => setSize(size + 1)} disabled={loadingMore}>
            {loadingMore ? "Loading…" : "Show more"}
          </Button>
        )}
      </div>

      {recentAssets && (error || stale) && (
        <div role="status" className="appear-late sticky bottom-0 z-10 mt-auto flex h-11 shrink-0 items-center gap-3 border-t border-border bg-bg-secondary px-4 text-[13px] sm:px-6">
          <p className="min-w-0 truncate">
            {error && <span className="text-status-error">{problem} </span>}
            Clips from {age === "now" ? "a moment" : age} ago.
            {!error && " Updating…"}
          </p>
          {error && (
            <Button type="button" variant="ghost" size="sm" className="ml-auto" disabled={isValidating} onClick={() => void mutateRecentAssets()}>
              {isValidating ? "Retrying…" : "Retry"}
            </Button>
          )}
        </div>
      )}
    </>
  );
}
