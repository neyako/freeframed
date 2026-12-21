import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act, type AnchorHTMLAttributes, type ReactNode } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import HomePage from "@/app/(dashboard)/page";
import { api } from "@/lib/api";
import type { AssetResponse } from "@/types";

const mocks = vi.hoisted(() => ({
  asset: {
    id: "asset-1",
    project_id: "project-1",
    name: "Hero.mov",
    description: null,
    asset_type: "video",
    status: "draft",
    folder_id: null,
    created_by: "user-1",
    created_at: "2026-07-07T00:00:00Z",
    updated_at: "2026-07-07T00:00:00Z",
    deleted_at: null,
    latest_version: null,
    thumbnail_url: null,
  } satisfies AssetResponse,
  mutateOwned: vi.fn<() => Promise<void>>(async () => undefined),
  setSize: vi.fn(),
  pages: [] as AssetResponse[][] | undefined,
  error: undefined as Error | undefined,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next/link", () => ({
  default: ({
    children,
    href,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement> & {
    readonly children: ReactNode;
    readonly href: string;
  }) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));

vi.mock("swr/infinite", () => ({
  default: () => ({
    data: mocks.pages,
    error: mocks.error,
    isLoading: false,
    mutate: mocks.mutateOwned,
    size: mocks.pages?.length ?? 1,
    setSize: mocks.setSize,
  }),
}));

vi.mock("@/lib/api", () => ({
  api: {
    get: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock("@/stores/auth-store", () => ({
  useAuthStore: () => ({
    user: { id: "user-1", name: "Neya", email: "neya@example.com" },
  }),
}));

vi.mock("@/components/dashboard/quick-share", () => ({
  QuickShare: () => <div data-testid="quick-share" />,
}));

vi.mock("@/components/dashboard/storage-meter", () => ({
  StorageMeter: () => <div data-testid="storage-meter" />,
}));

vi.mock("@/components/ui/confirm-dialog", () => ({
  ConfirmDialog: ({
    open,
    title,
    confirmLabel,
    onConfirm,
  }: {
    readonly open: boolean;
    readonly title: string;
    readonly confirmLabel: string;
    readonly onConfirm: () => Promise<void>;
  }) =>
    open ? (
      <div>
        <p>{title}</p>
        <button type="button" onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    ) : null,
}));

const mockedApi = vi.mocked(api);

describe("HomePage asset delete", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedApi.delete.mockResolvedValue(undefined);
    mocks.pages = [[mocks.asset]];
    mocks.error = undefined;
  });

  it("deletes an asset from the dashboard and revalidates the asset list", async () => {
    const user = userEvent.setup();
    render(<HomePage />);

    await user.click(screen.getByRole("button", { name: "Delete Hero.mov" }));
    expect(screen.getByText('Delete "Hero.mov"?')).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Delete asset" }));

    await waitFor(() => {
      expect(mockedApi.delete).toHaveBeenCalledWith("/assets/asset-1");
    });
    expect(mocks.mutateOwned).toHaveBeenCalledTimes(1);
  });

  it("offers more only when a page peeks past its size", async () => {
    const user = userEvent.setup();
    const page = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ ...mocks.asset, id: `asset-${i}`, name: `Clip ${i}` }));
    mocks.pages = [page(41)];
    const { rerender } = render(<HomePage />);

    expect(screen.getByText("Clip 39")).toBeInTheDocument();
    expect(screen.queryByText("Clip 40")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Show more" }));
    expect(mocks.setSize).toHaveBeenCalledWith(2);

    // Exactly 40: nothing peeked past, so no dead-end "Show more"
    mocks.pages = [page(40)];
    rerender(<HomePage />);
    expect(screen.getByText("Clip 39")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show more" })).not.toBeInTheDocument();
  });

  it("reports a failed load instead of an empty wall", async () => {
    const user = userEvent.setup();
    mocks.pages = undefined;
    mocks.error = new TypeError("Failed to fetch");
    render(<HomePage />);

    expect(screen.getByText("Server unreachable.")).toBeInTheDocument();
    expect(screen.queryByText("No clips waiting for review.")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(mocks.mutateOwned).toHaveBeenCalledTimes(1);
  });

  it("keeps the loaded clips on the wall when a refresh fails", () => {
    mocks.error = new TypeError("Failed to fetch");
    render(<HomePage />);

    expect(screen.getByRole("link", { name: /Hero\.mov/ })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Server unreachable. Clips from");
  });

  it("hydrates relative asset time from deterministic initial markup", async () => {
    // Given
    let clientRender = false;
    const getHoursSpy = vi
      .spyOn(Date.prototype, "getHours")
      .mockImplementation(() => (clientRender ? 18 : 8));
    const nowSpy = vi
      .spyOn(Date, "now")
      .mockImplementation(() =>
        Date.parse(clientRender ? "2026-07-07T18:00:00Z" : "2026-07-07T08:00:00Z"),
      );
    const serverHtml = renderToString(<HomePage />);
    const container = document.createElement("div");
    container.innerHTML = serverHtml;
    const serverText = container.textContent;
    document.body.appendChild(container);
    const recoverableErrors: unknown[] = [];
    let root: ReturnType<typeof hydrateRoot> | undefined;

    try {
      // When
      clientRender = true;
      await act(async () => {
        root = hydrateRoot(container, <HomePage />, {
          onRecoverableError: (error) => recoverableErrors.push(error),
        });
      });

      // Then
      await waitFor(() => {
        expect(container).toHaveTextContent("18h");
      });
      expect(recoverableErrors).toHaveLength(0);
      expect(serverText).not.toContain("Good morning");
      expect(serverText).not.toContain("8h");
    } finally {
      await act(async () => root?.unmount());
      container.remove();
      getHoursSpy.mockRestore();
      nowSpy.mockRestore();
    }
  });
});
