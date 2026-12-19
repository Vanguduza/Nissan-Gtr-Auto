"use client";

import styles from "./paynow-button.module.css";

/**
 * Official Paynow Zimbabwe hosted checkout button using the original Paynow badge asset.
 * Preserves an explicit accessible button label for screen readers and browser tests.
 */
export function PaynowButton({
  label = "Pay with Paynow",
  busy = false,
  disabled = false,
  onClick,
  type = "button",
}: {
  label?: string;
  busy?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  type?: "button" | "submit";
}) {
  return (
    <button
      type={type}
      className={styles.button}
      disabled={disabled || busy}
      onClick={onClick}
      aria-label={label}
    >
      <span className={styles.badgeFrame} aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src="/payments/paynow-badge.png"
          alt="Paynow secure online payments"
          className={styles.badgeImg}
          width={54}
          height={30}
        />
      </span>
      <span className={styles.label}>{busy ? "Opening Paynow…" : label}</span>
    </button>
  );
}

/** Compact authentic Paynow Zimbabwe badge for radio/method selection cards. */
export function PaynowInlineBadge() {
  return (
    <span className={styles.inlineBadge}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/payments/paynow-badge.png"
        alt="Paynow"
        className={styles.inlineBadgeImg}
        width={50}
        height={28}
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/payments/paynow-wordmark.png"
        alt=""
        aria-hidden="true"
        className={styles.wordmarkImg}
        width={88}
        height={18}
      />
    </span>
  );
}
