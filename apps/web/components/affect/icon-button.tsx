"use client";

import { forwardRef, type ComponentPropsWithoutRef, type ReactNode } from "react";

export type IconButtonProps = Omit<ComponentPropsWithoutRef<"button">, "children"> & {
  icon: ReactNode;
  label: string;
  variant?: "ghost" | "secondary" | "primary";
  size?: "sm" | "md";
  pressed?: boolean;
};

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton({
  icon,
  label,
  variant = "ghost",
  size = "md",
  pressed,
  title,
  className,
  type = "button",
  ...rest
}, ref) {
  const tone = VARIANTS.includes(variant) ? variant : "ghost";
  const scale = size === "sm" ? "sm" : "md";

  return (
    <button
      ref={ref}
      type={type}
      className={["ui-icbc", className].filter(Boolean).join(" ")}
      data-variant={tone}
      data-size={scale}
      aria-label={label}
      title={title ?? label}
      aria-pressed={pressed}
      {...rest}
    >
      <span className="ui-icbc__icon" aria-hidden="true">
        {icon}
      </span>
    </button>
  );
})

const VARIANTS = ["ghost", "secondary", "primary"];
