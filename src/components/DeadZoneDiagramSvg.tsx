/**
 * Clean line-style SVG schematic showing the three stages of Convoy's
 * dead-zone warning model: baseline estimate -> independent trip reports -> route alert.
 */
export function DeadZoneDiagramSvg() {
  return (
    <div
      className="rounded-[20px] border border-[#2A3038] bg-[#1B1F26] p-6 sm:p-8"
      aria-label="Diagram of how dead-zone warnings combine tower baselines, independent trip dropouts, and route lookahead"
      role="img"
    >
      <svg viewBox="0 0 720 156" fill="none" xmlns="http://www.w3.org/2000/svg" className="h-auto w-full">
        {/* Connecting line */}
        <line x1="120" y1="68" x2="600" y2="68" stroke="#2A3038" strokeWidth="2" />
        <line x1="120" y1="68" x2="360" y2="68" stroke="#5B8DEF" strokeWidth="2" strokeDasharray="5 5" />
        <line x1="360" y1="68" x2="600" y2="68" stroke="#FF7A45" strokeWidth="2" />

        {/* Node 1: Grid cell baseline */}
        <circle cx="120" cy="68" r="30" fill="#12151A" stroke="#5B8DEF" strokeWidth="1.75" />
        <rect x="108" y="56" width="24" height="24" rx="5" stroke="#5B8DEF" strokeWidth="1.75" />
        <line x1="120" y1="56" x2="120" y2="80" stroke="#5B8DEF" strokeOpacity="0.6" strokeWidth="1.25" />
        <line x1="108" y1="68" x2="132" y2="68" stroke="#5B8DEF" strokeOpacity="0.6" strokeWidth="1.25" />
        <text x="120" y="122" textAnchor="middle" fill="#F2F4F7" fontSize="13" fontWeight="600" fontFamily="Space Grotesk, sans-serif">
          Coverage grid
        </text>
        <text x="120" y="140" textAnchor="middle" fill="#98A2B3" fontSize="11.5" fontFamily="Inter, sans-serif">
          Heuristic baseline
        </text>

        {/* Node 2: Independent trip dropouts */}
        <circle cx="360" cy="68" r="30" fill="#12151A" stroke="#5B8DEF" strokeWidth="1.75" />
        <circle cx="350" cy="63" r="4" fill="#5B8DEF" />
        <circle cx="370" cy="63" r="4" fill="#5B8DEF" />
        <circle cx="360" cy="77" r="4" fill="#FF7A45" />
        <text x="360" y="122" textAnchor="middle" fill="#F2F4F7" fontSize="13" fontWeight="600" fontFamily="Space Grotesk, sans-serif">
          Independent trips
        </text>
        <text x="360" y="140" textAnchor="middle" fill="#98A2B3" fontSize="11.5" fontFamily="Inter, sans-serif">
          Abrupt drops verified
        </text>

        {/* Node 3: Ahead-of-route alert */}
        <circle cx="600" cy="68" r="30" fill="#12151A" stroke="#FF7A45" strokeWidth="2" />
        <path
          d="M600 54L613 78H587L600 54Z"
          stroke="#FF7A45"
          strokeWidth="1.75"
          strokeLinejoin="round"
        />
        <line x1="600" y1="63" x2="600" y2="70" stroke="#FF7A45" strokeWidth="1.75" strokeLinecap="round" />
        <circle cx="600" cy="74" r="1.2" fill="#FF7A45" />
        <text x="600" y="122" textAnchor="middle" fill="#F2F4F7" fontSize="13" fontWeight="600" fontFamily="Space Grotesk, sans-serif">
          Heads-up ahead
        </text>
        <text x="600" y="140" textAnchor="middle" fill="#98A2B3" fontSize="11.5" fontFamily="Inter, sans-serif">
          Sent before signal fades
        </text>
      </svg>
    </div>
  );
}
