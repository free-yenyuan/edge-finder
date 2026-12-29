"use client";

import React from "react";

export function EdgeFinderLogo({ size = 22 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      {/* Precision geometric frame: subtle machined chamfered outline */}
      <rect
        x="1.5"
        y="1.5"
        width="29"
        height="29"
        rx="6.5"
        fill="#16181C"
        stroke="rgba(255,255,255,0.12)"
        strokeWidth="1.2"
      />
      {/* Left orderbook depth rungs (subtle silver geometry) */}
      <path
        d="M7.5 11.5H13.5M7.5 16H11.5M7.5 20.5H14.5"
        stroke="#8B94A3"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      {/* Sharp ascending alpha "Edge" vector slicing cleanly upward-right */}
      <path
        d="M11 22.5L16.8 14.2L20.4 17.4L24.8 9.8"
        stroke="#F3F4F6"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Signal Orange precision apex spark */}
      <circle cx="24.8" cy="9.8" r="2.6" fill="#FF6B2C" />
      <circle cx="24.8" cy="9.8" r="5" fill="#FF6B2C" fillOpacity="0.22" />
    </svg>
  );
}
