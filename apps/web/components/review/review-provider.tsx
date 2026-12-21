"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { api, ApiError } from "@/lib/api";
import { openedAsset } from "@/lib/clip-transition";
import { useReviewStore } from "@/stores/review-store";
import type { CommentWithReplies } from "@/hooks/use-comments";
import type { AssetResponse, AssetVersion } from "@/types";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface CreateCommentPayload {
  body: string;
  version_id?: string;
  parent_id?: string;
  timecode_start?: number;
  timecode_end?: number;
  annotation?: { drawing_data: Record<string, unknown> };
}

interface ReviewContextValue {
  assetId: string;
  asset: AssetResponse | null;
  shareToken?: string;
  shareSession?: string | null;
  versions: AssetVersion[];
  comments: CommentWithReplies[];
  isLoading: boolean;
  error: string | null;
  addComment: (payload: CreateCommentPayload) => Promise<CommentWithReplies>;
  refetchComments: () => Promise<void>;
  refetchVersions: () => Promise<void>;
  pauseVideo: () => void;
  registerPauseHandler: (handler: () => void) => void;
}

// ─── Context ──────────────────────────────────────────────────────────────────

const ReviewContext = createContext<ReviewContextValue | null>(null);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isAssetVersionStatus(
  value: unknown,
): value is AssetVersion["processing_status"] {
  return (
    value === "uploading" ||
    value === "processing" ||
    value === "ready" ||
    value === "failed"
  );
}

function isAssetVersion(value: unknown): value is AssetVersion {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.asset_id === "string" &&
    typeof value.version_number === "number" &&
    isAssetVersionStatus(value.processing_status) &&
    typeof value.created_by === "string" &&
    typeof value.created_at === "string" &&
    (value.deleted_at === null || typeof value.deleted_at === "string")
  );
}

function parseAssetVersions(payload: unknown): AssetVersion[] {
  const values =
    Array.isArray(payload)
      ? payload
      : isRecord(payload) && Array.isArray(payload.versions)
        ? payload.versions
        : [];
  return values.filter(isAssetVersion);
}

function getPreferredVersion(
  allVersions: AssetVersion[],
  fallback: AssetVersion | null,
): AssetVersion | null {
  const newestFirst = [...allVersions].sort(
    (a, b) => b.version_number - a.version_number,
  );
  return (
    newestFirst.find((version) => version.processing_status === "ready") ??
    newestFirst[0] ??
    fallback
  );
}

function shouldPollVersion(version: AssetVersion | null | undefined): boolean {
  return (
    version?.processing_status === "uploading" ||
    version?.processing_status === "processing"
  );
}

function getRefreshedCurrentVersion(
  assetId: string,
  allVersions: AssetVersion[],
): AssetVersion | undefined {
  const currentVersion = useReviewStore.getState().currentVersion;
  return currentVersion?.asset_id === assetId
    ? allVersions.find((version) => version.id === currentVersion.id)
    : undefined;
}

function getKnownAsset(assetId: string): AssetResponse | null {
  return useReviewStore.getState().currentVersion?.asset_id === assetId
    ? openedAsset(assetId)
    : null;
}

// ─── Provider ─────────────────────────────────────────────────────────────────

interface ReviewProviderProps {
  assetId: string;
  shareToken?: string; // If set, uses share token API instead of authenticated API
  shareSession?: string | null;
  children: React.ReactNode;
}

export function ReviewProvider({
  assetId,
  shareToken,
  shareSession,
  children,
}: ReviewProviderProps) {
  const [known] = useState(() => (shareToken ? null : getKnownAsset(assetId)));
  const [asset, setAsset] = useState(known);
  const [versions, setVersions] = useState<AssetVersion[]>(() =>
    known?.latest_version ? [known.latest_version] : [],
  );
  const [comments, setComments] = useState<CommentWithReplies[]>([]);
  const [isLoading, setIsLoading] = useState(!known);
  const [error, setError] = useState<string | null>(null);
  const pauseHandlerRef = useRef<(() => void) | null>(null);

  const currentVersion = useReviewStore((s) => s.currentVersion);
  const setCurrentAsset = useReviewStore((s) => s.setCurrentAsset);
  const setCurrentVersion = useReviewStore((s) => s.setCurrentVersion);

  // Track whether component is still mounted to avoid state updates after unmount
  const mountedRef = useRef(true);
  const loadedAssetIdRef = useRef<string | null>(null);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // Leaving the asset: the next visit starts clean (playhead, range, drawing)
      useReviewStore.setState({
        currentAsset: null,
        rangeStart: null,
        rangeEnd: null,
        isDrawingMode: false,
        pendingAnnotation: null,
        activeAnnotation: null,
      });
    };
  }, []);

  const shareSessionParam = shareSession ? `&share_session=${encodeURIComponent(shareSession)}` : "";
  const shareSessionQuery = shareSession ? `?share_session=${encodeURIComponent(shareSession)}` : "";

  const fetchAsset = useCallback(async () => {
    try {
      let data: AssetResponse;

      if (shareToken) {
        const API_URL =
          process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
        const [streamRes, versionsRes] = await Promise.all([
          fetch(
            `${API_URL}/share/${shareToken}/stream/${assetId}?_=1${shareSessionParam}`,
            { credentials: "include" },
          ),
          fetch(
            `${API_URL}/share/${shareToken}/versions/${assetId}${shareSessionQuery}`,
            { credentials: "include" },
          ),
        ]);
        const streamData = streamRes.ok ? await streamRes.json() : null;
        let shareVersions: AssetVersion[] = [];
        if (versionsRes.ok) {
          const versionsData: unknown = await versionsRes.json();
          shareVersions = parseAssetVersions(versionsData);
        }
        data = {
          id: assetId,
          name: streamData?.name || "Asset",
          description: null,
          asset_type: streamData?.asset_type || "image",
          status: "in_review",
          folder_id: null,
          project_id: "",
          created_by: "",
          created_at: "",
          updated_at: "",
          deleted_at: null,
          stream_url: streamData?.url,
          thumbnail_url: streamData?.thumbnail_url,
          latest_version: streamData?.version_id
            ? {
                id: streamData.version_id,
                asset_id: assetId,
                version_number: 1,
                processing_status: "ready",
                created_by: "",
                created_at: "",
                deleted_at: null,
                files: [],
              }
            : null,
        } as AssetResponse;
        if (!mountedRef.current) return;
        loadedAssetIdRef.current = assetId;
        setError(null);
        setAsset(data);
        setCurrentAsset(data);
        setVersions(shareVersions);

        const refreshedCurrentVersion = getRefreshedCurrentVersion(
          assetId,
          shareVersions,
        );
        if (refreshedCurrentVersion) {
          setCurrentVersion(refreshedCurrentVersion);
        } else {
          const preferredVersion = getPreferredVersion(
            shareVersions,
            data.latest_version,
          );
          if (preferredVersion) {
            setCurrentVersion(preferredVersion);
          }
        }
      } else {
        const [assetData, allVersions] = await Promise.all([
          api.get<AssetResponse>(`/assets/${assetId}`),
          api.get<AssetVersion[]>(`/assets/${assetId}/versions`),
        ]);
        data = assetData;
        if (!mountedRef.current) return;
        const replacesKnown = known?.id === assetId && loadedAssetIdRef.current !== assetId;
        loadedAssetIdRef.current = assetId;
        setError(null);
        setAsset(data);
        setCurrentAsset(data);
        setVersions(allVersions ?? []);

        const refreshedCurrentVersion = replacesKnown
          ? undefined
          : getRefreshedCurrentVersion(assetId, allVersions ?? []);
        if (refreshedCurrentVersion) {
          setCurrentVersion(refreshedCurrentVersion);
        } else {
          const preferredVersion = getPreferredVersion(
            allVersions ?? [],
            data.latest_version,
          );
          if (preferredVersion) {
            setCurrentVersion(preferredVersion);
          }
        }
      }
    } catch (err) {
      if (!mountedRef.current) return;
      // A poll that hits a blip (phone waking up, flaky Wi-Fi) keeps the
      // loaded page; only a real denial or a failed first load is an error.
      const denied = err instanceof ApiError && (err.status === 403 || err.status === 404);
      if (!denied && loadedAssetIdRef.current === assetId) return;
      setError(err instanceof Error ? err.message : "Failed to load asset");
    }
  }, [assetId, known, shareToken, shareSessionParam, shareSessionQuery, setCurrentAsset, setCurrentVersion]);

  // Share mode only: the dashboard review page loads comments via useComments.
  const currentVersionId =
    currentVersion?.asset_id === assetId ? currentVersion.id : undefined;
  // Only the latest request may set state, so a slow response for a version
  // the viewer already switched away from can't overwrite the current one.
  const commentsRequestRef = useRef(0);
  const fetchComments = useCallback(async () => {
    if (!shareToken || !currentVersionId) return;
    const request = ++commentsRequestRef.current;
    try {
      const API_URL =
        process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
      const res = await fetch(
        `${API_URL}/share/${shareToken}/comments?asset_id=${assetId}&version_id=${currentVersionId}${shareSessionParam}`,
        { credentials: "include" },
      );
      const json = res.ok ? await res.json() : [];
      if (!mountedRef.current || request !== commentsRequestRef.current) return;
      // Handle both formats: array directly or {comments: [...]}
      setComments(Array.isArray(json) ? json : (json.comments ?? []));
    } catch {
      // Comments failing silently — asset is still viewable
    }
  }, [assetId, currentVersionId, shareToken, shareSessionParam]);

  const refetchComments = useCallback(async () => {
    await fetchComments();
  }, [fetchComments]);

  const refetchVersions = useCallback(async () => {
    try {
      let allVersions: AssetVersion[];
      if (shareToken) {
        const API_URL =
          process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
        const res = await fetch(
          `${API_URL}/share/${shareToken}/versions/${assetId}${shareSessionQuery}`,
          { credentials: "include" },
        );
        if (!res.ok) return;
        const json: unknown = await res.json();
        allVersions = parseAssetVersions(json);
      } else {
        allVersions = await api.get<AssetVersion[]>(`/assets/${assetId}/versions`);
      }
      if (!mountedRef.current) return;
      setVersions(allVersions ?? []);
      const refreshedCurrentVersion = getRefreshedCurrentVersion(
        assetId,
        allVersions ?? [],
      );
      if (refreshedCurrentVersion) {
        setCurrentVersion(refreshedCurrentVersion);
      } else {
        const preferredVersion = getPreferredVersion(allVersions ?? [], null);
        if (preferredVersion) setCurrentVersion(preferredVersion);
      }
    } catch {
      // ignore
    }
  }, [assetId, shareToken, shareSessionQuery, setCurrentVersion]);

  useEffect(() => {
    if (known?.id !== assetId) setIsLoading(true);
    setError(null);
    fetchAsset().finally(() => {
      if (mountedRef.current) setIsLoading(false);
    });
  }, [assetId, known, fetchAsset]);

  // Refetches when the viewer switches version — comments are per version.
  useEffect(() => {
    void fetchComments();
  }, [fetchComments]);

  const pollProcessing =
    versions.some(
      (version) => version.asset_id === assetId && shouldPollVersion(version),
    ) ||
    (currentVersion?.asset_id === assetId && shouldPollVersion(currentVersion));

  useEffect(() => {
    if (!pollProcessing) return;

    const tick = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      void fetchAsset();
    };

    const intervalId = window.setInterval(tick, 5000);
    const onVisibility = () => {
      if (!document.hidden) void fetchAsset();
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [pollProcessing, fetchAsset]);

  const addComment = useCallback(
    async (payload: CreateCommentPayload): Promise<CommentWithReplies> => {
      let comment: CommentWithReplies;
      if (shareToken) {
        const API_URL =
          process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
        };
        // Include guest identity if available (for non-authenticated users)
        const guestFields: Record<string, string> = {};
        try {
          const stored = localStorage.getItem("ff_guest_identity");
          if (stored) {
            const guest = JSON.parse(stored);
            guestFields.guest_name = guest.name;
            guestFields.guest_email = guest.email;
          }
        } catch {}
        const res = await fetch(`${API_URL}/share/${shareToken}/comment?_=1${shareSessionParam}`, {
          method: "POST",
          headers,
          body: JSON.stringify({ ...payload, ...guestFields, asset_id: assetId }),
          credentials: "include",
        });
        if (!res.ok) throw new Error("Failed to post comment");
        comment = await res.json();
      } else {
        comment = await api.post<CommentWithReplies>(
          `/assets/${assetId}/comments`,
          payload,
        );
      }
      if (mountedRef.current) {
        // Replies nest under their parent, so refetch the tree instead of appending.
        if (payload.parent_id) void fetchComments();
        else setComments((prev) => [...prev, comment]);
      }
      return comment;
    },
    [assetId, fetchComments, shareSessionParam, shareToken],
  );

  const pauseVideo = useCallback(() => {
    if (pauseHandlerRef.current) {
      pauseHandlerRef.current();
    }
  }, []);

  const registerPauseHandler = useCallback((handler: () => void) => {
    pauseHandlerRef.current = handler;
  }, []);

  const value = useMemo<ReviewContextValue>(
    () => ({
      assetId,
      asset,
      shareToken,
      shareSession,
      versions,
      comments,
      isLoading,
      error,
      addComment,
      refetchComments,
      refetchVersions,
      pauseVideo,
      registerPauseHandler,
    }),
    [
      assetId,
      asset,
      shareToken,
      shareSession,
      versions,
      comments,
      isLoading,
      error,
      addComment,
      refetchComments,
      refetchVersions,
      pauseVideo,
      registerPauseHandler,
    ],
  );

  return (
    <ReviewContext.Provider value={value}>{children}</ReviewContext.Provider>
  );
}

// ─── Hook ─────────────────────────────────────────────────────────────────────

export function useReview(): ReviewContextValue {
  const ctx = useContext(ReviewContext);
  if (!ctx) {
    throw new Error("useReview must be used inside <ReviewProvider>");
  }
  return ctx;
}
