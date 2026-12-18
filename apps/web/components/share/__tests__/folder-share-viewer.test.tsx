import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  FolderShareViewer,
  collectAllAssetsRecursive,
  handleDownloadAll,
} from "../folder-share-viewer";
import { ShareReviewScreen } from "../share-review-screen";

const mocks = vi.hoisted(() => ({
  addComment: vi.fn(),
  refetchComments: vi.fn<() => Promise<void>>(),
}));

const currentVersion = {
  id: "version-1",
  asset_id: "asset-1",
  version_number: 1,
  processing_status: "ready" as const,
  created_by: "uploader-1",
  created_at: "2026-07-13T00:00:00Z",
  deleted_at: null,
  files: [],
};

vi.mock("@/components/review/review-provider", () => ({
  ReviewProvider: ({ children }: { readonly children: ReactNode }) => children,
  useReview: () => ({
    asset: {
      id: "asset-1",
      name: "Still.png",
      asset_type: "image",
    },
    versions: [currentVersion],
    isLoading: false,
    comments: [],
    refetchComments: mocks.refetchComments,
    addComment: mocks.addComment,
  }),
}));

vi.mock("@/stores/review-store", () => ({
  useReviewStore: (selector?: (s: Record<string, unknown>) => unknown) => {
    const s = {
      currentVersion,
      isDrawingMode: false,
      focusedCommentId: null,
    }
    return selector ? selector(s) : s
  },
}));

vi.mock("@/hooks/use-comments", () => ({ useComments: () => ({}) }));
// Preset identity so the viewer doesn't fetch /auth/me through the fetch stub
vi.mock("@/stores/auth-store", () => ({
  useAuthStore: (selector: (s: { user: { id: string }; fetchUser: () => Promise<void> }) => unknown) =>
    selector({ user: { id: "user-1" }, fetchUser: async () => {} }),
}));
vi.mock("@/components/review/video-player", () => ({ VideoPlayer: () => null }));
vi.mock("@/components/review/image-viewer", () => ({
  ImageViewer: () => <div>Image viewer</div>,
}));
vi.mock("@/components/review/audio-player", () => ({ AudioPlayer: () => null }));
vi.mock("@/components/review/comment-panel", () => ({ CommentPanel: () => null }));
vi.mock("@/components/review/comment-input", () => ({
  CommentInput: ({ onSubmit, visibilityLocked }: {
    readonly onSubmit: (draft: { body: string }) => Promise<void>;
    readonly visibilityLocked?: boolean;
  }) => (
    <button
      type="button"
      data-visibility-locked={visibilityLocked ? "true" : "false"}
      onClick={() => void onSubmit({ body: "Looks good" })}
    >
      Submit comment
    </button>
  ),
}));
vi.mock("@/components/review/annotation-overlay", () => ({ AnnotationOverlay: () => null }));
vi.mock("@/components/review/annotation-canvas", () => ({ AnnotationCanvas: () => null }));

describe("ShareReviewScreen identity", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.refetchComments.mockResolvedValue(undefined);
    fetchMock.mockResolvedValue(new Response("{}", { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn((query: string) => ({
        matches: query.includes("min-width: 768px"),
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  });

  it("submits through the share endpoint without guest fields when viewerName is set", async () => {
    mocks.addComment.mockResolvedValue({ id: "comment-1" });
    render(
      <ShareReviewScreen
        token="token"
        assetId="asset-1"
        assetName="Still.png"
        viewerName="Pat Reviewer"
        permission="comment"
        allowDownload={false}
        watermark={null}
      />,
    );

    const submitButton = await screen.findByRole("button", { name: "Submit comment" });
    expect(submitButton).toHaveAttribute("data-visibility-locked", "true");
    fireEvent.click(submitButton);

    await waitFor(() => expect(mocks.addComment).toHaveBeenCalledOnce());
    expect(screen.queryByText("Leave a comment")).not.toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();

    const payload = mocks.addComment.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(payload).toMatchObject({ body: "Looks good", version_id: "version-1" });
    expect(payload).not.toHaveProperty("guest_name");
    expect(payload).not.toHaveProperty("guest_email");
  });

  it("keeps the guest identity prompt for anonymous viewers", async () => {
    render(
      <ShareReviewScreen
        token="token"
        assetId="asset-1"
        assetName="Still.png"
        viewerName={null}
        permission="comment"
        allowDownload={false}
        watermark={null}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "Submit comment" }));

    expect(await screen.findByText("Leave a comment")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(mocks.addComment).not.toHaveBeenCalled();
  });
});

describe("ShareReviewScreen watermark", () => {
  beforeEach(() => {
    localStorage.clear();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    });
  });

  it("tiles the guest's email over the media, falling back to the link text", async () => {
    localStorage.setItem("ff_guest_identity", JSON.stringify({ name: "Sam", email: "sam@brand.co" }));
    const { unmount } = render(
      <ShareReviewScreen
        token="token"
        assetId="asset-1"
        assetName="Still.png"
        viewerName={null}
        permission="view"
        allowDownload={false}
        watermark="Launch cut"
      />,
    );

    const overlay = await screen.findByTestId("share-watermark");
    expect(overlay).toHaveClass("pointer-events-none");
    // The stored identity lands in an effect after the overlay's first paint
    await waitFor(() =>
      expect(decodeURIComponent(screen.getByTestId("share-watermark").style.backgroundImage)).toContain("sam@brand.co"),
    );
    unmount();

    localStorage.clear();
    render(
      <ShareReviewScreen
        token="token"
        assetId="asset-1"
        assetName="Still.png"
        viewerName={null}
        permission="view"
        allowDownload={false}
        watermark="Launch cut"
      />,
    );
    expect(
      decodeURIComponent((await screen.findByTestId("share-watermark")).style.backgroundImage),
    ).toContain("Launch cut");
  });

  it("renders no overlay when the link is not watermarked", async () => {
    render(
      <ShareReviewScreen
        token="token"
        assetId="asset-1"
        assetName="Still.png"
        viewerName={null}
        permission="view"
        allowDownload={false}
        watermark={null}
      />,
    );

    await screen.findByText("Image viewer");
    expect(screen.queryByTestId("share-watermark")).not.toBeInTheDocument();
  });
});

describe("FolderShareViewer pagination, Download All, and saved appearance", () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", fetchMock);
    document.documentElement.removeAttribute("data-theme");
    document.documentElement.style.removeProperty("--accent");
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn((query: string) => ({
        matches: query.includes("min-width: 768px"),
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  });

  it("collectAllAssetsRecursive follows subfolder continuation pages and honors 429 Retry-After", async () => {
    const sleeps: number[] = [];
    fetchMock.mockImplementation(async (input) => {
      const url = new URL(String(input));
      const folderId = url.searchParams.get("folder_id");
      const subfolderPage = url.searchParams.get("subfolder_page");

      if (!folderId && subfolderPage === "1") {
        return new Response(
          JSON.stringify({
            assets: [{ id: "a-root", name: "root.mp4", asset_type: "video", thumbnail_url: null, file_size: 10, duration_seconds: null, comment_count: 0, created_by_name: null, created_at: "2026-01-01T00:00:00Z" }],
            subfolders: [{ id: "sf-1", name: "Folder 1", item_count: 1, thumbnail_urls: [] }],
            total: 1,
            page: 1,
            per_page: 500,
            subfolders_total: 2,
            subfolder_page: 1,
            subfolder_per_page: 500,
            has_more_subfolders: true,
          }),
          { status: 200 },
        );
      }
      if (!folderId && subfolderPage === "2") {
        // Rate limit the first attempt for subfolder page 2
        if (sleeps.length === 0) {
          return new Response("too many", { status: 429, headers: { "Retry-After": "4" } });
        }
        return new Response(
          JSON.stringify({
            assets: [],
            subfolders: [{ id: "sf-2", name: "Folder 501", item_count: 1, thumbnail_urls: [] }],
            total: 1,
            page: 1,
            per_page: 1,
            subfolders_total: 2,
            subfolder_page: 2,
            subfolder_per_page: 500,
            has_more_subfolders: false,
          }),
          { status: 200 },
        );
      }
      if (folderId === "sf-1" || folderId === "sf-2") {
        return new Response(
          JSON.stringify({
            assets: [{ id: `a-${folderId}`, name: `${folderId}.mp4`, asset_type: "video", thumbnail_url: null, file_size: 10, duration_seconds: null, comment_count: 0, created_by_name: null, created_at: "2026-01-01T00:00:00Z" }],
            subfolders: [],
            total: 1,
            page: 1,
            per_page: 500,
            subfolders_total: 0,
            subfolder_page: 1,
            subfolder_per_page: 500,
            has_more_subfolders: false,
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    });

    const items = await collectAllAssetsRecursive("tok", null, null, {
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });

    expect(items.map((i) => i.id)).toEqual(["a-root", "a-sf-1", "a-sf-2"]);
    expect(sleeps).toEqual([4_000]);
  });

  it("handleDownloadAll bounds concurrency, retries 429 across >120 assets, and reports persistent failures", async () => {
    const assets = Array.from({ length: 121 }, (_, idx) => ({
      id: `asset-${idx + 1}`,
      name: `clip-${idx + 1}.mp4`,
      asset_type: "video",
      thumbnail_url: null,
      file_size: 10,
      duration_seconds: null,
      comment_count: 0,
      created_by_name: null,
      created_at: "2026-01-01T00:00:00Z",
    }));

    let inFlightStreamCalls = 0;
    let maxInFlightStreamCalls = 0;
    let stream121Attempts = 0;
    const sleeps: number[] = [];
    const triggered: string[] = [];

    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/assets?")) {
        return new Response(
          JSON.stringify({
            assets,
            subfolders: [],
            total: assets.length,
            page: 1,
            per_page: 500,
            subfolders_total: 0,
            subfolder_page: 1,
            subfolder_per_page: 500,
            has_more_subfolders: false,
          }),
          { status: 200 },
        );
      }
      inFlightStreamCalls += 1;
      maxInFlightStreamCalls = Math.max(maxInFlightStreamCalls, inFlightStreamCalls);
      try {
        if (url.includes("/stream/asset-121?")) {
          stream121Attempts += 1;
          if (stream121Attempts === 1) {
            return new Response("rate limited", { status: 429, headers: { "Retry-After": "5" } });
          }
        }
        return new Response(JSON.stringify({ url: `https://cdn.test/${url}` }), { status: 200 });
      } finally {
        inFlightStreamCalls -= 1;
      }
    });

    const okResult = await handleDownloadAll("tok", null, null, {
      downloadDelayMs: 0,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      trigger: (url) => {
        triggered.push(url);
      },
    });

    expect(maxInFlightStreamCalls).toBe(1);
    expect(okResult.traversalFailed).toBe(false);
    expect(okResult.attempted).toBe(121);
    expect(okResult.downloaded).toBe(121);
    expect(okResult.failedAssets).toEqual([]);
    expect(triggered).toHaveLength(121);
    expect(sleeps).toEqual([5_000]);

    // Persistent failure on one asset must be reported rather than silently ignored
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/assets?")) {
        return new Response(
          JSON.stringify({
            assets: assets.slice(0, 2),
            subfolders: [],
            total: 2,
            page: 1,
            per_page: 500,
            subfolders_total: 0,
            has_more_subfolders: false,
          }),
          { status: 200 },
        );
      }
      if (url.includes("/stream/asset-2?")) {
        return new Response("rate limited", { status: 429, headers: { "Retry-After": "1" } });
      }
      return new Response(JSON.stringify({ url: "https://cdn.test/1" }), { status: 200 });
    });

    const partialResult = await handleDownloadAll("tok", null, null, {
      downloadDelayMs: 0,
      maxRetries: 1,
      sleep: async () => {},
      trigger: () => {},
    });

    expect(partialResult.attempted).toBe(2);
    expect(partialResult.downloaded).toBe(1);
    expect(partialResult.failedAssets).toEqual([{ id: "asset-2", name: "clip-2.mp4" }]);
  });

  it("loads additional subfolder pages, preserves saved list/sort/open appearance, and shows Download All errors", async () => {
    fetchMock.mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/assets")) {
        const sfPage = url.searchParams.get("subfolder_page") ?? "1";
        if (sfPage === "1") {
          return new Response(
            JSON.stringify({
              assets: [
                {
                  id: "a-z",
                  name: "Zebra.mp4",
                  asset_type: "video",
                  thumbnail_url: null,
                  file_size: 200,
                  duration_seconds: null,
                  comment_count: 0,
                  created_by_name: "Editor",
                  created_at: "2026-02-01T00:00:00Z",
                },
                {
                  id: "a-a",
                  name: "Alpha.mp4",
                  asset_type: "video",
                  thumbnail_url: null,
                  file_size: 100,
                  duration_seconds: null,
                  comment_count: 0,
                  created_by_name: "Editor",
                  created_at: "2026-01-01T00:00:00Z",
                },
              ],
              subfolders: [{ id: "sf-1", name: "Sub 1", item_count: 1, thumbnail_urls: [] }],
              total: 2,
              page: 1,
              per_page: 24,
              subfolders_total: 2,
              subfolder_page: 1,
              subfolder_per_page: 500,
              has_more_subfolders: true,
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            assets: [],
            subfolders: [{ id: "sf-2", name: "Sub 501", item_count: 1, thumbnail_urls: [] }],
            total: 2,
            page: 1,
            per_page: 1,
            subfolders_total: 2,
            subfolder_page: 2,
            subfolder_per_page: 500,
            has_more_subfolders: false,
          }),
          { status: 200 },
        );
      }
      // Fail download URL requests to verify UI alert reporting
      return new Response("server error", { status: 500 });
    });

    const { unmount } = render(
      <FolderShareViewer
        token="tok"
        folderName="Client Delivery"
        title="Client Delivery"
        permission="view"
        allowDownload={true}
        appearance={{
          layout: "list",
          sort_by: "name",
          open_in_viewer: false,
          theme: "light",
          accent_color: "#123456",
        }}
        watermark={null}
      />,
    );

    // Saved theme and accent_color (including Tailwind --accent-rgb) applied
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(document.documentElement.style.getPropertyValue("--accent")).toBe("#123456");
    expect(document.documentElement.style.getPropertyValue("--accent-rgb")).toBe("18 52 86");

    // List layout column headers & name-sorted order (Alpha before Zebra despite older created_at)
    expect(await screen.findByText("Alpha.mp4")).toBeInTheDocument();
    expect(screen.getByText("Size")).toBeInTheDocument();
    const assetTitles = screen
      .getAllByText(/\.mp4$/)
      .map((el) => el.textContent);
    expect(assetTitles).toEqual(["Alpha.mp4", "Zebra.mp4"]);

    // open_in_viewer: false prevents double-clicking from opening the fullscreen viewer
    fireEvent.doubleClick(screen.getByText("Alpha.mp4"));
    expect(screen.queryByText("Image viewer")).not.toBeInTheDocument();

    // Subfolder continuation button loads page 2
    const loadMoreFoldersBtn = screen.getByRole("button", { name: "Load more folders" });
    fireEvent.click(loadMoreFoldersBtn);
    expect(await screen.findByText("Sub 501")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Load more folders" })).not.toBeInTheDocument(),
    );

    // Download All reports failed downloads visibly via role="alert"
    fireEvent.click(screen.getByRole("button", { name: /Download All/i }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Could not download/i);

    unmount();
    expect(document.documentElement.getAttribute("data-theme")).toBeNull();
    expect(document.documentElement.style.getPropertyValue("--accent")).toBe("");
    expect(document.documentElement.style.getPropertyValue("--accent-rgb")).toBe("");
  });

  it("reports traversalFailed when a continuation page shifts or ends short of total", async () => {
    // Page 1 reports total=2 with 1 item, then page 2 returns empty (e.g. item moved mid-traversal)
    fetchMock.mockImplementation(async (input) => {
      const url = new URL(String(input));
      const page = url.searchParams.get("page");
      if (page === "1") {
        return new Response(
          JSON.stringify({
            assets: [{ id: "a-1", name: "one.mp4", asset_type: "video", thumbnail_url: null, file_size: 10, duration_seconds: null, comment_count: 0, created_by_name: null, created_at: "2026-01-01T00:00:00Z" }],
            subfolders: [],
            total: 2,
            page: 1,
            per_page: 500,
            subfolders_total: 0,
            subfolder_page: 1,
            subfolder_per_page: 500,
            has_more_subfolders: false,
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          assets: [],
          subfolders: [],
          total: 1,
          page: 2,
          per_page: 500,
          subfolders_total: 0,
          subfolder_page: 1,
          subfolder_per_page: 1,
          has_more_subfolders: false,
        }),
        { status: 200 },
      );
    });

    const assetShiftResult = await handleDownloadAll("tok", null, null, {
      downloadDelayMs: 0,
      sleep: async () => {},
      trigger: () => {},
    });
    expect(assetShiftResult.traversalFailed).toBe(true);

    // Subfolder continuation returning duplicate-only page must also fail traversal
    fetchMock.mockImplementation(async (input) => {
      const url = new URL(String(input));
      const sfPage = url.searchParams.get("subfolder_page");
      return new Response(
        JSON.stringify({
          assets: [],
          subfolders: [{ id: "sf-1", name: "Folder 1", item_count: 1, thumbnail_urls: [] }],
          total: 0,
          page: 1,
          per_page: sfPage === "1" ? 500 : 1,
          subfolders_total: 2,
          subfolder_page: Number(sfPage),
          subfolder_per_page: 500,
          has_more_subfolders: sfPage === "1",
        }),
        { status: 200 },
      );
    });

    const sfShiftResult = await handleDownloadAll("tok", null, null, {
      downloadDelayMs: 0,
      sleep: async () => {},
      trigger: () => {},
    });
    expect(sfShiftResult.traversalFailed).toBe(true);

    // Empty continuation page with UNCHANGED total exercises the empty-page guard directly
    fetchMock.mockImplementation(async (input) => {
      const url = new URL(String(input));
      const page = url.searchParams.get("page");
      return new Response(
        JSON.stringify({
          assets:
            page === "1"
              ? [{ id: "a-1", name: "one.mp4", asset_type: "video", thumbnail_url: null, file_size: 10, duration_seconds: null, comment_count: 0, created_by_name: null, created_at: "2026-01-01T00:00:00Z" }]
              : [],
          subfolders: [],
          total: 2,
          page: Number(page),
          per_page: 500,
          subfolders_total: 0,
          subfolder_page: 1,
          subfolder_per_page: page === "1" ? 500 : 1,
          has_more_subfolders: false,
        }),
        { status: 200 },
      );
    });

    const emptySameTotalResult = await handleDownloadAll("tok", null, null, {
      downloadDelayMs: 0,
      sleep: async () => {},
      trigger: () => {},
    });
    expect(emptySameTotalResult.traversalFailed).toBe(true);

    // Asset moved into root while subfolder page 2 loads (total changes during subfolder pagination)
    fetchMock.mockImplementation(async (input) => {
      const url = new URL(String(input));
      const sfPage = url.searchParams.get("subfolder_page");
      if (sfPage === "1") {
        return new Response(
          JSON.stringify({
            assets: [],
            subfolders: [{ id: "sf-1", name: "Folder 1", item_count: 1, thumbnail_urls: [] }],
            total: 0,
            page: 1,
            per_page: 500,
            subfolders_total: 2,
            subfolder_page: 1,
            subfolder_per_page: 500,
            has_more_subfolders: true,
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          assets: [],
          subfolders: [{ id: "sf-2", name: "Folder 2", item_count: 0, thumbnail_urls: [] }],
          total: 1,
          page: 1,
          per_page: 1,
          subfolders_total: 2,
          subfolder_page: 2,
          subfolder_per_page: 500,
          has_more_subfolders: false,
        }),
        { status: 200 },
      );
    });

    const assetMovedDuringSubfolderPaging = await handleDownloadAll("tok", null, null, {
      downloadDelayMs: 0,
      sleep: async () => {},
      trigger: () => {},
    });
    expect(assetMovedDuringSubfolderPaging.traversalFailed).toBe(true);

    // Child folder moved into root while asset page 2 loads (subfolders_total changes during asset pagination)
    fetchMock.mockImplementation(async (input) => {
      const url = new URL(String(input));
      const page = url.searchParams.get("page");
      if (page === "1") {
        return new Response(
          JSON.stringify({
            assets: [{ id: "a-1", name: "one.mp4", asset_type: "video", thumbnail_url: null, file_size: 10, duration_seconds: null, comment_count: 0, created_by_name: null, created_at: "2026-01-01T00:00:00Z" }],
            subfolders: [],
            total: 2,
            page: 1,
            per_page: 500,
            subfolders_total: 0,
            subfolder_page: 1,
            subfolder_per_page: 500,
            has_more_subfolders: false,
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          assets: [{ id: "a-2", name: "two.mp4", asset_type: "video", thumbnail_url: null, file_size: 10, duration_seconds: null, comment_count: 0, created_by_name: null, created_at: "2026-01-01T00:00:00Z" }],
          subfolders: [],
          total: 2,
          page: 2,
          per_page: 500,
          subfolders_total: 1,
          subfolder_page: 1,
          subfolder_per_page: 1,
          has_more_subfolders: false,
        }),
        { status: 200 },
      );
    });

    const folderMovedDuringAssetPaging = await handleDownloadAll("tok", null, null, {
      downloadDelayMs: 0,
      sleep: async () => {},
      trigger: () => {},
    });
    expect(folderMovedDuringAssetPaging.traversalFailed).toBe(true);
  });

  it("discards late continuation responses after navigating to a child folder", async () => {
    let resolveRootPage2!: (res: Response) => void;
    const rootPage2Promise = new Promise<Response>((resolve) => {
      resolveRootPage2 = resolve;
    });

    fetchMock.mockImplementation((input) => {
      const url = new URL(String(input));
      const folderId = url.searchParams.get("folder_id");
      const sfPage = url.searchParams.get("subfolder_page") ?? "1";

      if (!folderId && sfPage === "1") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              assets: [],
              subfolders: [{ id: "sf-child", name: "Child Folder", item_count: 1, thumbnail_urls: [] }],
              total: 0,
              page: 1,
              per_page: 24,
              subfolders_total: 2,
              subfolder_page: 1,
              subfolder_per_page: 500,
              has_more_subfolders: true,
            }),
            { status: 200 },
          ),
        );
      }
      if (!folderId && sfPage === "2") {
        return rootPage2Promise;
      }
      if (folderId === "sf-child") {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              assets: [{ id: "a-child", name: "InsideChild.mp4", asset_type: "video", thumbnail_url: null, file_size: 10, duration_seconds: null, comment_count: 0, created_by_name: null, created_at: "2026-01-01T00:00:00Z" }],
              subfolders: [],
              total: 1,
              page: 1,
              per_page: 24,
              subfolders_total: 0,
              subfolder_page: 1,
              subfolder_per_page: 500,
              has_more_subfolders: false,
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(new Response("not found", { status: 404 }));
    });

    // Existing light-theme preference is NOT overwritten when link has default theme="dark"
    document.documentElement.setAttribute("data-theme", "light");
    render(
      <FolderShareViewer
        token="tok"
        folderName="Root"
        title="Root"
        permission="view"
        allowDownload={false}
        appearance={{ theme: "dark" }}
        watermark={null}
      />,
    );

    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    expect(await screen.findByText("Child Folder")).toBeInTheDocument();

    // Start loading root's page 2 subfolders, then immediately navigate into Child Folder
    fireEvent.click(screen.getByRole("button", { name: "Load more folders" }));
    fireEvent.click(screen.getByText("Child Folder"));
    expect(await screen.findByText("InsideChild.mp4")).toBeInTheDocument();

    // Resolve the stale root page-2 response; it must NOT pollute Child Folder
    resolveRootPage2(
      new Response(
        JSON.stringify({
          assets: [],
          subfolders: [{ id: "sf-root-501", name: "Stale Root 501", item_count: 0, thumbnail_urls: [] }],
          total: 0,
          page: 1,
          per_page: 1,
          subfolders_total: 2,
          subfolder_page: 2,
          subfolder_per_page: 500,
          has_more_subfolders: false,
        }),
        { status: 200 },
      ),
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("Stale Root 501")).not.toBeInTheDocument();
  });
});
