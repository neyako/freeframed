"use client";

import * as React from "react";
import Link from "next/link";
import { Upload } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { ProgressTrack } from "@/components/ui/progress";
import { CopyButton } from "@/components/review/share-link-control-primitives";
import { api } from "@/lib/api";
import {
  getUploadDisplayProgress,
  useUploadStore,
  type UploadStatus,
} from "@/stores/upload-store";
import type { Project } from "@/types";

const QUICK_SHARE_NAME = "Quick Shares";

function hasFiles(event: DragEvent): boolean {
  return event.dataTransfer?.types.includes("Files") ?? false;
}

export function QuickShare({ disabled = false }: { disabled?: boolean }) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const projectRequestRef = React.useRef<Promise<Project> | null>(null);
  const [project, setProject] = React.useState<Project | null>(null);
  const [projectError, setProjectError] = React.useState<string | null>(null);
  const [uploadId, setUploadId] = React.useState<string | null>(null);
  const [fileError, setFileError] = React.useState<string | null>(null);
  // "video" while a video is dragged over the page, "other" for anything else
  const [dragKind, setDragKind] = React.useState<"video" | "other" | null>(null);
  const dragDepth = React.useRef(0);
  const { files, startUpload } = useUploadStore();
  const activeUpload = files.find((file) => file.id === uploadId);
  const assetId = activeUpload?.assetId ?? null;
  const assetUrl =
    assetId && activeUpload?.status === "complete"
      ? `${typeof window !== "undefined" ? window.location.origin : ""}/assets/${assetId}`
      : null;

  const ensureQuickShareProject = React.useCallback(async () => {
    if (project) return project;
    if (!projectRequestRef.current) {
      setProjectError(null);
      projectRequestRef.current = api
        .post<Project>("/projects/quick-share")
        .then((nextProject) => {
          setProject(nextProject);
          return nextProject;
        })
        .catch((err) => {
          setProjectError(err instanceof Error ? err.message : "Failed to prepare Quick Shares");
          throw err;
        })
        .finally(() => {
          projectRequestRef.current = null;
        });
    }
    return projectRequestRef.current;
  }, [project]);

  async function handleFile(file: File | null) {
    if (!file || disabled) return;
    if (!file.type.startsWith("video/")) {
      setFileError("Choose a video file.");
      return;
    }

    setFileError(null);

    let quickProject: Project;
    try {
      quickProject = await ensureQuickShareProject();
    } catch (err) {
      if (err instanceof Error) return;
      throw err;
    }

    const nextUploadId = startUpload(file, quickProject.id, file.name, QUICK_SHARE_NAME, null, {
      source: "quick-share",
    });
    setUploadId(nextUploadId);
  }

  function handleDragEnter(event: DragEvent) {
    if (!hasFiles(event)) return;
    event.preventDefault();
    if (disabled) return;
    dragDepth.current += 1;
    // File names aren't readable until drop, but item MIME types are
    const item = Array.from(event.dataTransfer?.items ?? []).find((i) => i.kind === "file");
    setDragKind(!item || item.type.startsWith("video/") || item.type === "" ? "video" : "other");
  }

  function handleDragLeave() {
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragKind(null);
  }

  function handleDragOver(event: DragEvent) {
    if (hasFiles(event)) event.preventDefault();
  }

  function handleDrop(event: DragEvent) {
    if (!hasFiles(event)) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDragKind(null);
    void handleFile(event.dataTransfer?.files[0] ?? null);
  }

  React.useEffect(() => {
    window.addEventListener("dragenter", handleDragEnter);
    window.addEventListener("dragover", handleDragOver);
    window.addEventListener("dragleave", handleDragLeave);
    window.addEventListener("drop", handleDrop);
    return () => {
      window.removeEventListener("dragenter", handleDragEnter);
      window.removeEventListener("dragover", handleDragOver);
      window.removeEventListener("dragleave", handleDragLeave);
      window.removeEventListener("drop", handleDrop);
    };
  });

  const progress = activeUpload ? getUploadDisplayProgress(activeUpload) : undefined;
  const uploadError =
    activeUpload?.status === "failed"
      ? activeUpload.error ?? "Upload failed"
      : null;
  const message = projectError ?? fileError ?? uploadError;

  const statusLabel: Record<UploadStatus, string> = {
    pending: "Queued",
    uploading: "Uploading",
    processing: "Processing",
    complete: "Ready",
    failed: "Failed",
    cancelled: "Cancelled",
  };

  return (
    <section aria-labelledby="quick-share" className="contents">
      <div
        data-drop-zone
        data-drag={dragKind ?? undefined}
        className={cn(
          "wall-tile flex flex-col items-center justify-center gap-2 border border-dashed border-border-strong text-center transition-[color,background-color,border-color,opacity] hover:border-text-tertiary focus-within:border-border-focus",
          disabled && "pointer-events-none opacity-40",
          dragKind === "video" && "border-accent bg-accent/10",
          dragKind === "other" && "border-status-error",
        )}
      >
        <h2 id="quick-share" className="sr-only">Quick share</h2>
        <Upload size={18} aria-hidden />
        <p aria-live="polite" className="px-2 text-[13px] font-semibold">
          {dragKind === "video" ? "Release to upload" : dragKind === "other" ? "Videos only" : (
            <>
              <span className="pointer-coarse:hidden">Drop video</span>
              <span className="hidden pointer-coarse:inline">Upload video</span>
            </>
          )}
        </p>
        <button
          type="button"
          disabled={disabled}
          className="absolute inset-0 rounded-[inherit]"
          onClick={() => inputRef.current?.click()}
        >
          <span className="sr-only">Choose video</span>
        </button>
        <input
          ref={inputRef}
          type="file"
          accept="video/*"
          hidden
          aria-label="Choose video"
          onChange={(event) => {
            void handleFile(event.currentTarget.files?.[0] ?? null);
            event.currentTarget.value = "";
          }}
        />
      </div>

      {message && <p role="alert" className="wall-row text-sm text-status-error">{message}</p>}

      {activeUpload && (
        <div className="wall-row space-y-1.5">
          <div className="flex items-center gap-3 text-[13px]">
            <p className="min-w-0 flex-1 truncate text-text-primary">{activeUpload.fileName}</p>
            <span className="tabular-nums text-[12px] text-text-tertiary">
              {statusLabel[activeUpload.status]}
              {typeof progress === "number" &&
                (activeUpload.status === "uploading" || activeUpload.status === "processing") &&
                ` ${progress}%`}
            </span>
          </div>
          {typeof progress === "number" &&
            activeUpload.status !== "failed" &&
            activeUpload.status !== "complete" && <ProgressTrack value={progress} />}
        </div>
      )}

      {assetUrl && assetId && (
        <div className="wall-row flex items-center gap-2">
          <p className="min-w-0 flex-1 truncate font-mono text-[12px] text-text-secondary">{assetUrl}</p>
          <CopyButton text={assetUrl} disabled={false} />
          <Button asChild variant="secondary" size="sm">
            <Link href={`/assets/${assetId}`}>Open asset</Link>
          </Button>
        </div>
      )}
    </section>
  );
}
