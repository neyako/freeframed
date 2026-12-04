"use client";

import * as React from "react";
import { ChevronDown, Link2 } from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Segmented } from "@/components/ui/segmented";
import { Switch } from "@/components/ui/switch";
import { dateInputValue, endOfDayISO } from "@/lib/utils";
import type { SharePermission, ShareVisibility } from "@/types";
import { ControlRow, CopyButton } from "./share-link-control-primitives";
import type {
  ManagedShareLink,
  ShareLinkCandidate,
  ShareLinkPatch,
} from "./share-targets";

const SHARE_PERMISSION_OPTIONS = [
  { value: "view", label: "View" },
  { value: "comment", label: "Comment" },
] satisfies readonly {
  readonly value: SharePermission;
  readonly label: string;
}[];
const SHARE_PERMISSION_VALUES: readonly string[] = SHARE_PERMISSION_OPTIONS.map(
  (option) => option.value,
);

function getShareUrl(link: Pick<ShareLinkCandidate, "token" | "url">) {
  return (
    link.url ??
    `${typeof window !== "undefined" ? window.location.origin : ""}/share/${link.token}`
  );
}

function toExpirationValue(value: string) {
  if (!value) return null;
  return endOfDayISO(value);
}

function isSharePermission(value: string): value is SharePermission {
  return SHARE_PERMISSION_VALUES.includes(value);
}

interface LinkControlsProps {
  readonly link: ManagedShareLink;
  readonly saving: boolean;
  readonly error: string | null;
  readonly onPatch: (updates: ShareLinkPatch) => void;
  readonly onRevoke: () => void;
}

export function LinkControls({
  link,
  saving,
  error,
  onPatch,
  onRevoke,
}: LinkControlsProps) {
  const [passphraseEnabled, setPassphraseEnabled] = React.useState(
    Boolean(link.has_password),
  );
  const [passphrase, setPassphrase] = React.useState("");
  const [confirmOpen, setConfirmOpen] = React.useState(false);
  const url = getShareUrl(link);
  const visibility = link.visibility ?? "public";
  const permission = isSharePermission(link.permission) ? link.permission : null;

  React.useEffect(() => {
    setPassphraseEnabled(Boolean(link.has_password));
    setPassphrase("");
  }, [link.has_password, link.token]);

  function handlePassphraseToggle(checked: boolean) {
    setPassphraseEnabled(checked);
    if (!checked) {
      setPassphrase("");
      onPatch({ password: "" });
    }
  }

  function handlePassphraseBlur() {
    const nextPassphrase = passphrase.trim();
    if (nextPassphrase) onPatch({ password: nextPassphrase });
  }

  return (
    <div>
      <div className="flex items-center gap-2 border-b border-border px-5 py-[18px]">
        <div className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded border border-border bg-bg-primary px-3">
          <Link2 className="h-4 w-4 shrink-0 text-text-secondary" />
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-text-secondary">
            {url}
          </span>
        </div>
        <CopyButton text={url} disabled={saving} />
      </div>

      <ControlRow label="Access" group>
        {permission ? (
          <Segmented
            options={SHARE_PERMISSION_OPTIONS}
            value={permission}
            onChange={(nextPermission) => {
              if (!saving) onPatch({ permission: nextPermission });
            }}
            className={saving ? "pointer-events-none opacity-50" : undefined}
          />
        ) : (
          <span className="select-none text-[12.5px] text-text-secondary">
            {link.permission}
          </span>
        )}
      </ControlRow>

      <ControlRow label="Visibility">
        <div className="relative">
          <select
            aria-label="Visibility"
            value={visibility}
            disabled={saving}
            onChange={(event) =>
              onPatch({ visibility: event.target.value as ShareVisibility })
            }
            className="h-9 cursor-pointer appearance-none rounded border border-border-strong bg-bg-primary pl-3 pr-8 text-[13px] text-text-primary outline-none transition-colors hover:bg-bg-hover focus:border-accent disabled:cursor-not-allowed disabled:opacity-50"
          >
            <option value="public" className="bg-bg-elevated">Anyone with the link</option>
            <option value="secure" className="bg-bg-elevated">Signed-in users only</option>
          </select>
          <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-text-tertiary" />
        </div>
      </ControlRow>

      {/* Watermarked links never allow downloads (the API rejects the combo). */}
      <ControlRow label="Allow download">
        <Switch
          aria-label="Allow download"
          size="sm"
          checked={link.allow_download}
          disabled={saving || Boolean(link.show_watermark)}
          onCheckedChange={(allowDownload) => onPatch({ allow_download: allowDownload })}
        />
      </ControlRow>

      <ControlRow
        label="Passphrase"
        footer={
          passphraseEnabled ? (
            <input
              type="password"
              aria-label="Link passphrase"
              value={passphrase}
              onChange={(event) => setPassphrase(event.target.value)}
              onBlur={handlePassphraseBlur}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
              disabled={saving}
              placeholder="Passphrase"
              className="h-[38px] w-full rounded border border-border-strong bg-bg-primary px-3 font-mono text-xs text-text-primary placeholder:text-text-tertiary focus:border-accent focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
            />
          ) : null
        }
      >
        <Switch
          aria-label="Passphrase"
          size="sm"
          checked={passphraseEnabled}
          disabled={saving}
          onCheckedChange={handlePassphraseToggle}
        />
      </ControlRow>

      <ControlRow label="Watermark">
        <Switch
          aria-label="Watermark"
          size="sm"
          checked={Boolean(link.show_watermark)}
          disabled={saving}
          onCheckedChange={(showWatermark) =>
            onPatch(
              showWatermark
                ? { show_watermark: true, allow_download: false }
                : { show_watermark: false },
            )
          }
        />
      </ControlRow>

      <ControlRow label="Expiration" group>
        <input
          type="date"
          aria-label="Expiration date"
          value={dateInputValue(link.expires_at)}
          onChange={(event) =>
            onPatch({ expires_at: toExpirationValue(event.target.value) })
          }
          disabled={saving}
          className="h-[38px] rounded border border-border-strong bg-bg-primary px-3 font-mono text-xs text-text-primary focus:border-accent focus:outline-none disabled:cursor-not-allowed disabled:opacity-50"
        />
      </ControlRow>

      {error && <p className="px-5 py-3 text-xs text-status-error">{error}</p>}

      <div className="flex items-center justify-between gap-4 px-5 py-[15px]">
        <div className="min-w-0">
          <p className="text-sm font-medium text-text-primary">Revoke link</p>
          <p className="mt-0.5 text-xs text-text-secondary">
            Revoke this link immediately
          </p>
        </div>
        <button
          type="button"
          onClick={() => setConfirmOpen(true)}
          disabled={saving}
          className="inline-flex h-[34px] items-center rounded border border-accent-line bg-transparent px-3.5 text-[12.5px] text-accent transition-colors hover:border-accent hover:bg-accent-muted disabled:cursor-not-allowed disabled:opacity-50"
        >
          Revoke
        </button>
        <ConfirmDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title="Revoke share link?"
          description="Anyone using this link will lose access until you create a new share link."
          confirmLabel="Revoke link"
          variant="danger"
          loading={saving}
          onConfirm={onRevoke}
        />
      </div>
    </div>
  );
}
