"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  Maximize,
  Minimize,
  Play,
  Volume2,
  VolumeX,
  ChevronDown,
  ChevronUp,
  Check,
  Repeat,
  Download,
} from "lucide-react";
import { cn, formatTime } from "@/lib/utils";
import { IconButton } from "@/components/affect/icon-button";
import { Timecode } from "@/components/shared/timecode";
import { cutAt, mergedCuts, toEditTime, toSourceTime } from "@/lib/cuts";
import { api } from "@/lib/api";
import { useReviewStore, useFormatPosition, type TimeFormat } from "@/stores/review-store";
import { useVideoPlayer } from "@/hooks/use-video-player";
import { resolveStreamUrl } from "@/components/share/share-stream";
import { useReview } from "./review-provider";
import { usePlaybackHold } from "./use-playback-hold";
import { PlaybackIcon } from "./playback-icon";
import { VideoAmbient } from "./video-ambient";
import { ProgressBar, releaseFocus } from "./progress-bar";
import type { Comment } from "@/types";

// ─── Types ────────────────────────────────────────────────────────────────────

interface StreamUrlResponse {
  url: string;
}

interface VideoPlayerProps {
  assetId: string;
  comments?: Comment[];
  overlay?: React.ReactNode;
  className?: string;
  /** Pre-fetched stream URL (for share mode — skips authenticated API call) */
  initialStreamUrl?: string | null;
  poster?: string | null;
  /** When set, a download button appears in the transport bar. Gate by permission at the call site. */
  onDownload?: () => void;
}

const SPEED_OPTIONS = [1, 1.25, 1.5, 2, 4, 8, 16] as const;

export function VideoPlayer({
  assetId,
  comments = [],
  overlay,
  className,
  initialStreamUrl,
  poster,
  onDownload,
}: VideoPlayerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [streamUrl, setStreamUrl] = useState<string | null>(null);
  const [remaining, setRemaining] = useState(false);
  const [resolution, setResolution] = useState("");
  const [loop, setLoop] = useState(false);
  const [editView, setEditView] = useState(false);

  const isDrawingMode = useReviewStore((s) => s.isDrawingMode);
  const timeFormat = useReviewStore((s) => s.timeFormat);
  const setTimeFormat = useReviewStore((s) => s.setTimeFormat);
  const versionId = useReviewStore((s) => s.currentVersion?.id);
  const { registerPauseHandler, shareToken } = useReview();
  const [timeFormatOpen, setTimeFormatOpen] = useState(false);
  const timeFormatRef = useRef<HTMLDivElement>(null);
  const [qualityOpen, setQualityOpen] = useState(false);
  const [aspect, setAspect] = useState(16 / 9);
  const stageRef = useRef<HTMLDivElement>(null);
  // A press on the picture that only dismissed a dropdown must not also toggle
  // playback. Cleared at the next stage pointerdown, so a right-click or a drag
  // off the picture (no click follows) cannot swallow a later click.
  const swallowStageClickRef = useRef(false);

  // Close time format dropdown on outside click
  useEffect(() => {
    if (!timeFormatOpen) return;
    const handleClick = (e: MouseEvent) => {
      if (
        timeFormatRef.current &&
        !timeFormatRef.current.contains(e.target as Node)
      ) {
        setTimeFormatOpen(false);
        if (stageRef.current?.contains(e.target as Node)) {
          swallowStageClickRef.current = true;
        }
      }
    };
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [timeFormatOpen]);

  const displayTime = useFormatPosition();

  // Load the stream URL — reset immediately on asset/version change so the old
  // video doesn't keep playing while the new URL is being fetched.
  useEffect(() => {
    setQualityOpen(false);
    setStreamUrl(null);
    if (initialStreamUrl) {
      setStreamUrl(resolveStreamUrl(initialStreamUrl));
      return;
    }
    let cancelled = false;
    const query = versionId ? `?version_id=${versionId}` : "";
    api
      .get<StreamUrlResponse>(`/assets/${assetId}/stream${query}`)
      .then((data) => {
        // HLS proxy returns relative paths — prepend API URL
        if (!cancelled) setStreamUrl(resolveStreamUrl(data.url));
      })
      .catch(() => {
        /* stream URL errors handled by player error state */
      });
    return () => {
      cancelled = true;
    };
  }, [assetId, versionId, initialStreamUrl]);

  const player = useVideoPlayer(streamUrl);
  const { start, finish, active: isHoldingFast } = usePlaybackHold(player);

  const {
    videoRef,
    isPlaying,
    currentTime,
    duration,
    buffered,
    volume,
    isMuted,
    playbackRate,
    qualityLevels,
    currentQuality,
    selectedQuality,
    isLoading,
    isFullscreen,
    error,
    pause,
    togglePlay,
    seek,
    setPlaybackRate,
    setQuality,
    toggleMute,
    toggleFullscreen,
  } = player;

  const activeQuality = qualityLevels.find(level => level.index === currentQuality)?.label ?? resolution;
  const selectedLabel = qualityLevels.find(level => level.index === selectedQuality)?.label;
  const qualityLabel = selectedLabel || activeQuality || "Auto";
  const autoLabel = activeQuality ? `Auto (${activeQuality})` : "Auto";
  const qualityOptions = useMemo(() => {
    const options = qualityLevels.map(({ index, label, width, height, bitrate }) => ({
      index, label, bitrate, pixels: Math.min(width || height, height),
    }));
    options.sort((a, b) => b.pixels - a.pixels || b.bitrate - a.bitrate);
    return [...options, { index: -1, label: autoLabel }];
  }, [qualityLevels, autoLabel]);

  // Edit view plays the video as it will be cut: the bar and clock run on
  // after-cut time and playback jumps over each cut. Source view is untouched.
  const cuts = useMemo(() => mergedCuts(comments, duration), [comments, duration]);
  const editCuts = editView && cuts.length > 0 ? cuts : null;
  const elapsed = editCuts ? toEditTime(currentTime, editCuts) : currentTime;
  const total = editCuts ? toEditTime(duration, editCuts) : duration;
  const time = remaining ? Math.max(0, total - elapsed) : elapsed;
  const switchTime = remaining ? "Show elapsed time" : "Show remaining time";

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !editCuts) return;
    // Only while playing, so a paused step or comment click can still land in a cut
    const skip = () => {
      const cut = video.paused ? undefined : cutAt(video.currentTime, editCuts);
      if (!cut) return;
      if (cut.end < video.duration - 0.05) {
        video.currentTime = cut.end;
      } else if (video.loop && toSourceTime(0, editCuts) < cut.start) {
        // A cut that runs to the end: loop to the first kept frame...
        video.currentTime = toSourceTime(0, editCuts);
      } else {
        // ...or stop on the last kept frame, not at the end inside the cut
        // (also where everything is cut, so there is nothing to loop)
        video.pause();
        video.currentTime = Math.max(0, cut.start - 0.01);
      }
    };
    // Per-frame where supported; timeupdate (~4Hz) can show a sliver of the cut
    if (typeof video.requestVideoFrameCallback === "function") {
      let handle = 0;
      const onFrame = () => {
        skip();
        handle = video.requestVideoFrameCallback(onFrame);
      };
      handle = video.requestVideoFrameCallback(onFrame);
      return () => video.cancelVideoFrameCallback(handle);
    }
    video.addEventListener("timeupdate", skip);
    return () => video.removeEventListener("timeupdate", skip);
  }, [editCuts, videoRef]);

  // Relative seeks step through the edit in edit view, so stepping back past
  // a cut crosses it instead of landing inside it
  const seekBy = useCallback(
    (delta: number, from: number) => {
      seek(editCuts ? toSourceTime(toEditTime(from, editCuts) + delta, editCuts) : from + delta);
    },
    [seek, editCuts],
  );

  useEffect(() => {
    registerPauseHandler(pause);
  }, [registerPauseHandler, pause]);

  const handleSpeedCycle = useCallback(() => {
    const idx = SPEED_OPTIONS.indexOf(
      playbackRate as (typeof SPEED_OPTIONS)[number],
    );
    const next = SPEED_OPTIONS[(idx + 1) % SPEED_OPTIONS.length];
    setPlaybackRate(next);
  }, [playbackRate, setPlaybackRate]);

  useEffect(() => {
    const stepFrame = (direction: 1 | -1) => {
      const video = videoRef.current;
      if (!video) return;
      pause();
      const fps =
        useReviewStore.getState().currentVersion?.files?.find((f) => f.fps)
          ?.fps ?? 24;
      seekBy(direction / fps, video.currentTime);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        qualityOpen ||
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        isDrawingMode
      ) {
        return;
      }

      const nowTime = videoRef.current?.currentTime ?? 0;

      switch (e.code) {
        case "Space":
          if (e.defaultPrevented || (e.target instanceof Element && e.target.closest("button, a, select, [contenteditable]"))) return;
          e.preventDefault();
          if (!e.repeat) start("space");
          break;
        case "ArrowLeft":
          e.preventDefault();
          seekBy(-5, nowTime);
          break;
        case "ArrowRight":
          e.preventDefault();
          seekBy(5, nowTime);
          break;
        case "KeyJ":
          seekBy(-10, nowTime);
          break;
        case "KeyK":
          togglePlay();
          break;
        case "KeyL":
          handleSpeedCycle();
          break;
        case "Comma":
          stepFrame(-1);
          break;
        case "Period":
          stepFrame(1);
          break;
        case "KeyI":
          useReviewStore.getState().setRangeStart(nowTime);
          break;
        case "KeyO":
          useReviewStore.getState().setRangeEnd(nowTime);
          break;
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space" && finish("space") === "tap") togglePlay();
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
    };
  }, [togglePlay, seekBy, isDrawingMode, handleSpeedCycle, pause, videoRef, start, finish, qualityOpen]);

  const handleContainerClick = useCallback(() => {
    if (swallowStageClickRef.current) {
      swallowStageClickRef.current = false;
      return;
    }
    if (!isDrawingMode) {
      togglePlay();
    }
  }, [togglePlay, isDrawingMode]);

  function updateFrame(event: React.SyntheticEvent<HTMLVideoElement>) {
    const { videoWidth, videoHeight } = event.currentTarget;
    if (!videoWidth || !videoHeight) return;
    setAspect(videoWidth / videoHeight);
    setResolution(`${Math.min(videoWidth, videoHeight)}p`);
  }

  const handleFullscreen = useCallback(() => {
    if (containerRef.current) {
      toggleFullscreen(containerRef.current);
    }
  }, [toggleFullscreen]);

  return (
    <div
      ref={containerRef}
      style={{ "--video-aspect": aspect } as React.CSSProperties}
      className={cn(
        "review-video flex min-h-0 flex-col h-full w-full",
        isFullscreen ? "fixed inset-0 z-50 bg-bg-primary" : "relative",
        className,
      )}
    >
      <div
        ref={stageRef}
        className="video-stage relative grid min-h-0 flex-1 cursor-pointer select-none place-items-center touch-none"
        onPointerDownCapture={() => {
          swallowStageClickRef.current = false;
        }}
        onClick={handleContainerClick}
        onPointerDown={event => {
          if (isDrawingMode || event.button !== 0 || !event.isPrimary) return;
          event.currentTarget.setPointerCapture?.(event.pointerId);
          start("pointer");
        }}
        onPointerUp={event => {
          if (event.isPrimary && finish("pointer") === "hold") swallowStageClickRef.current = true;
        }}
        onPointerCancel={() => finish("pointer")}
        onContextMenu={(e) => e.preventDefault()}
      >
        <div className="video-frame relative">
          {!isFullscreen && <VideoAmbient videoRef={videoRef} />}
          <video
            ref={videoRef}
            data-review-video
            data-portrait={aspect < 1 || undefined}
            onLoadedMetadata={updateFrame}
            onResize={updateFrame}
            onEmptied={() => setResolution("")}
            className={cn("absolute inset-0 h-full w-full object-contain", isDrawingMode && "pointer-events-none")}
            poster={poster ?? undefined}
            playsInline
            preload="metadata"
            loop={loop}
          />
          {overlay && <div className="absolute inset-0 overflow-hidden">{overlay}</div>}
        </div>

        {!qualityOpen && !isPlaying && !isLoading && !error && !isDrawingMode && currentTime === 0 && (
          <span aria-hidden className="pointer-events-none absolute inset-0 grid place-items-center">
            <span className="grid h-12 w-12 place-items-center rounded-full bg-black/50 text-white sm:h-16 sm:w-16">
              <Play size={22} fill="currentColor" />
            </span>
          </span>
        )}
        {isLoading && (
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span className="rounded bg-black/60 px-2 py-1 text-[12px] text-white/80">Loading…</span>
          </div>
        )}

        {/* Hold-to-fast indicator */}
        {isHoldingFast && (
          <div className="animate-ff-rise-in pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 z-10 rounded bg-black/70 px-2.5 py-1 font-mono text-xs text-white">
            2x ››
          </div>
        )}

        {/* Error state */}
        {error && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/60">
            <p className="text-status-error text-sm">{error}</p>
          </div>
        )}
      </div>

      {/* A clicked control
          neither takes focus nor leaves it in the comment box, so the next
          I / O / Enter marks and adds a cut; Tab focus still works as usual.
          Popover triggers (aria-expanded) keep normal focus, so Enter while
          their popover is open stays with them instead of adding a cut. */}
      <div
        className="review-transport relative flex shrink-0 items-center"
        onMouseDown={(e) => {
          const button = (e.target as HTMLElement).closest("button");
          if (!button || button.hasAttribute("aria-expanded")) return;
          e.preventDefault();
          releaseFocus();
        }}
      >
        <IconButton
          icon={<PlaybackIcon playing={isPlaying} />}
          label={isPlaying ? "Pause" : "Play"}
          onClick={togglePlay}
        />
        <ProgressBar
          className="video-timeline"
          currentTime={currentTime}
          duration={duration}
          buffered={buffered}
          comments={comments}
          streamUrl={streamUrl}
          cuts={editCuts}
          onSeek={seek}
        />
        <div className="relative flex shrink-0 items-center" ref={timeFormatRef}>
          <button
            type="button"
            onClick={() => setRemaining(value => !value)}
            aria-label={switchTime}
            title={switchTime}
            className="video-counter font-mono"
          >
            <span className="counter-value" key={remaining ? "remaining" : "elapsed"}>
              {remaining && "−"}
              <span className={shareToken || editCuts ? undefined : "review-phone"}>{formatTime(remaining ? Math.ceil(time) : time)}</span>
              {!shareToken && !editCuts && (
                <span className="review-desktop"><Timecode value={displayTime(remaining && timeFormat === "standard" ? Math.ceil(time) : time)} /></span>
              )}
            </span>
          </button>
          {!shareToken && (
            <button
              type="button"
              aria-label="Time format"
              onClick={() => setTimeFormatOpen(value => !value)}
              aria-expanded={timeFormatOpen}
              className="review-desktop flex h-8 w-5 items-center justify-center rounded-sm hover:bg-bg-hover"
            >
              <ChevronUp
                className={cn(
                  "h-3 w-3 text-text-tertiary transition-transform",
                  timeFormatOpen && "rotate-180",
                )}
              />
            </button>
          )}
          {timeFormatOpen && (
            <div className="video-popover origin-bottom animate-ff-pop-in review-desktop left-1/2 w-48 -translate-x-1/2">
              <div className="px-2 py-1.5 text-[12px] text-text-tertiary">
                Time format
              </div>
              {(
                [
                  { id: "frames" as TimeFormat, label: "Frames" },
                  { id: "standard" as TimeFormat, label: "Standard" },
                  { id: "timecode" as TimeFormat, label: "Timecode" },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  className={cn(
                    "flex w-full items-center justify-between px-3 py-2 text-[13px] transition-colors",
                    timeFormat === item.id
                      ? "text-text-primary"
                      : "text-text-secondary hover:bg-bg-hover",
                  )}
                  onClick={() => {
                    setTimeFormat(item.id);
                    setTimeFormatOpen(false);
                  }}
                >
                  {item.label}
                  {timeFormat === item.id && (
                    <Check className="h-4 w-4 text-accent" />
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="review-desktop transport-options flex items-center gap-1">
          <IconButton
            label={isMuted ? "Unmute" : "Mute"}
            icon={
              <span className="t-icon-swap" data-state={isMuted || !volume ? "b" : "a"}>
                <Volume2 className="t-icon" data-icon="a" />
                <VolumeX className="t-icon" data-icon="b" />
              </span>
            }
            onClick={toggleMute}
          />
          {!shareToken && <IconButton icon={<Repeat />} label="Loop" pressed={loop} onClick={() => setLoop(p => !p)} />}
          {/* Download (only when caller grants permission) */}
          {onDownload && (
            <button
              onClick={onDownload}
              className="flex h-7 w-7 items-center justify-center rounded text-text-tertiary hover:text-text-primary transition-colors"
              aria-label="Download"
            >
              <Download className="h-4 w-4" />
            </button>
          )}
        </div>
        {cuts.length > 0 && (
          <div className="timeline-choice flex rounded-md border border-border text-[12px] overflow-hidden" role="group" aria-label="Timeline">
            {([false, true] as const).map((edit) => (
              <button
                key={String(edit)}
                onClick={() => setEditView(edit)}
                aria-pressed={editView === edit}
                title={edit ? "Play it as cut" : "Original timeline"}
                className={cn(
                  "px-2.5 py-1 transition-colors",
                  editView === edit ? "bg-bg-elevated text-text-primary" : "text-text-tertiary hover:text-text-primary",
                )}
              >
                {edit ? "Cut" : "Original"}
                <span className="ml-1 tabular-nums md:hidden">{formatTime(edit ? toEditTime(duration, cuts) : duration)}</span>
              </button>
            ))}
          </div>
        )}
        {qualityLevels.length > 1 ? (
          <Dialog.Root open={qualityOpen} onOpenChange={setQualityOpen}>
            <Dialog.Trigger asChild>
              <button type="button" className="video-resolution" aria-label="Resolution" title={selectedLabel ?? autoLabel}>
                <span className="counter-value" key={selectedQuality}>{qualityLabel}</span>
                <ChevronDown size={12} aria-hidden />
              </button>
            </Dialog.Trigger>
            <Dialog.Portal container={containerRef.current}>
              <Dialog.Overlay className="quality-backdrop" />
              <Dialog.Content
                className="quality-menu origin-bottom-right data-[state=open]:animate-ff-pop-in data-[state=closed]:animate-ff-pop-out"
                aria-describedby={undefined}
                onOpenAutoFocus={e => {
                  const selected = containerRef.current?.querySelector<HTMLButtonElement>('.quality-options [aria-pressed="true"]');
                  if (!selected) return;
                  e.preventDefault();
                  selected.focus();
                }}
              >
                <Dialog.Title className="sr-only">Video resolution</Dialog.Title>
                <div className="quality-options">
                  {qualityOptions.map(level => (
                    <button
                      key={level.index}
                      type="button"
                      aria-pressed={selectedQuality === level.index}
                      onClick={() => {
                        setQuality(level.index);
                        setQualityOpen(false);
                      }}
                    >
                      {level.label}
                      {selectedQuality === level.index && <Check size={16} className="text-accent" />}
                    </button>
                  ))}
                </div>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        ) : resolution && (
          <span className="video-resolution" title="Video resolution">{resolution}</span>
        )}
        <IconButton
          label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
          icon={
            <span className="t-icon-swap" data-state={isFullscreen ? "b" : "a"}>
              <Maximize className="t-icon" data-icon="a" />
              <Minimize className="t-icon" data-icon="b" />
            </span>
          }
          onClick={handleFullscreen}
        />
      </div>
    </div>
  );
}
