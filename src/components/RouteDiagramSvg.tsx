/**
 * Minimal vector line-art schematic illustrating vehicles traveling together
 * along a winding route approaching a flagged signal-gap zone.
 * Pure inline SVG — zero stock photos, crisp dark-surface contrast.
 */
export function RouteDiagramSvg() {
  return (
    <div
      className="relative overflow-hidden rounded-[24px] border border-[#2A3038] bg-[#1B1F26] p-6 sm:p-8"
      aria-label="Schematic diagram showing vehicles sharing a route with an upcoming signal-gap alert"
      role="img"
    >
      <svg
        viewBox="0 0 560 360"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="h-auto w-full"
      >
        {/* Subtle topographic contour lines */}
        <path
          d="M-20 80C90 40 190 120 310 70C420 25 500 95 580 55"
          stroke="#2A3038"
          strokeWidth="1"
        />
        <path
          d="M-20 150C110 110 210 205 335 140C445 85 510 165 580 125"
          stroke="#2A3038"
          strokeWidth="1"
        />
        <path
          d="M-20 230C125 190 220 290 360 220C465 170 520 245 580 210"
          stroke="#2A3038"
          strokeWidth="1"
        />
        <path
          d="M-20 305C140 270 250 350 390 290C475 255 525 310 580 285"
          stroke="#2A3038"
          strokeWidth="1"
        />

        {/* Upcoming grid cell highlight (dashed dead-zone segment ahead) */}
        <rect
          x="355"
          y="78"
          width="112"
          height="78"
          rx="14"
          fill="#FF7A45"
          fillOpacity="0.08"
          stroke="#FF7A45"
          strokeOpacity="0.55"
          strokeWidth="1.5"
          strokeDasharray="6 5"
        />
        <text
          x="411"
          y="60"
          textAnchor="middle"
          fill="#FF7A45"
          fontSize="13"
          fontWeight="600"
          fontFamily="Inter, sans-serif"
          letterSpacing="0.03em"
        >
          Signal gap ahead
        </text>

        {/* Main planned route line */}
        <path
          d="M52 276C122 272 152 212 222 198C294 184 328 136 412 117C458 107 488 94 522 72"
          stroke="#2A3038"
          strokeWidth="8"
          strokeLinecap="round"
        />
        {/* Active traveled segment (soft blue) */}
        <path
          d="M52 276C122 272 152 212 222 198C270 188 298 164 334 143"
          stroke="#5B8DEF"
          strokeWidth="3"
          strokeLinecap="round"
        />
        {/* Lookahead projection (amber dashed) */}
        <path
          d="M334 143C360 129 384 122 412 117"
          stroke="#FF7A45"
          strokeWidth="2.5"
          strokeDasharray="5 5"
          strokeLinecap="round"
        />

        {/* Trailing vehicle node */}
        <circle cx="96" cy="267" r="14" fill="#12151A" stroke="#5B8DEF" strokeWidth="1.75" />
        <circle cx="96" cy="267" r="4.5" fill="#5B8DEF" />
        <text
          x="96"
          y="305"
          textAnchor="middle"
          fill="#98A2B3"
          fontSize="13"
          fontFamily="Inter, sans-serif"
        >
          Rear vehicle
        </text>

        {/* Mid vehicle node */}
        <circle cx="204" cy="204" r="14" fill="#12151A" stroke="#5B8DEF" strokeWidth="1.75" />
        <circle cx="204" cy="204" r="4.5" fill="#5B8DEF" />
        <text
          x="204"
          y="241"
          textAnchor="middle"
          fill="#98A2B3"
          fontSize="13"
          fontFamily="Inter, sans-serif"
        >
          Middle vehicle
        </text>

        {/* Lead vehicle node */}
        <circle cx="334" cy="143" r="18" fill="#12151A" stroke="#FF7A45" strokeWidth="2" />
        <path
          d="M329 147L335 136L340 147L334.5 144.2L329 147Z"
          fill="#FF7A45"
        />
        <text
          x="334"
          y="185"
          textAnchor="middle"
          fill="#F2F4F7"
          fontSize="13.5"
          fontWeight="600"
          fontFamily="Inter, sans-serif"
        >
          Lead vehicle
        </text>

        {/* Dead-zone waypoint icon inside dashed cell */}
        <line x1="401" y1="107" x2="421" y2="127" stroke="#FF7A45" strokeWidth="2" strokeLinecap="round" />
        <path
          d="M402 121C406 117 411 116 415 117"
          stroke="#FF7A45"
          strokeOpacity="0.6"
          strokeWidth="1.75"
          strokeLinecap="round"
        />
        <circle cx="411" cy="127" r="2" fill="#FF7A45" />

        {/* Voice link arc between mid and lead */}
        <path
          d="M222 190C258 148 286 135 316 135"
          stroke="#5B8DEF"
          strokeOpacity="0.45"
          strokeWidth="1.25"
          strokeDasharray="3 4"
        />
      </svg>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[#2A3038] pt-4 text-xs text-[#98A2B3]">
        <span>Live positions stay synced across every vehicle in your trip.</span>
        <span className="font-medium text-[#F2F4F7]">Heading-aware warning preview</span>
      </div>
    </div>
  );
}
