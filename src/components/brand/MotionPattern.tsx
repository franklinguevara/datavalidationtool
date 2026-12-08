/**
 * Fallback for the sign-in photograph (DESIGN_SPEC §4.2): subtle, low-contrast flowing lines in
 * --brand-primary at ≤ 10 % opacity. Decorative only. Drifts slowly; still with reduced motion.
 * TODO(brand): replace with an approved Crowley operations photograph under a navy overlay.
 */
export function MotionPattern({ className }: { className?: string }) {
  const lines = Array.from({ length: 14 }, (_, i) => i);
  return (
    <svg className={className} viewBox="0 0 600 800" preserveAspectRatio="xMidYMid slice" aria-hidden focusable="false">
      <g fill="none" stroke="currentColor" strokeWidth="1.5" className="motion-drift">
        {lines.map((i) => {
          const y = 120 + i * 42;
          return <path key={i} d={`M -40 ${y} C 140 ${y - 90 + i * 4}, 300 ${y + 110 - i * 3}, 640 ${y - 30}`} opacity={0.35 + (i % 4) * 0.2} />;
        })}
      </g>
    </svg>
  );
}
