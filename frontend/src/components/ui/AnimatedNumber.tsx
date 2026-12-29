import { useEffect, useRef, useState } from 'react';
import { createSpring, stepSpring } from '../../lib/spring';

/**
 * Smooth spring-interpolated kinetic numeric odometer for live telemetry values.
 */
export function AnimatedNumber({
  value,
  digits = 0,
  suffix = '',
  fallback = '—',
  className = '',
}: {
  value: number | null | undefined;
  digits?: number;
  suffix?: string;
  fallback?: string;
  className?: string;
}) {
  const springRef = useRef(createSpring(value ?? 0));
  const [display, setDisplay] = useState<string>(() =>
    value === null || value === undefined || !Number.isFinite(value)
      ? fallback
      : `${value.toFixed(digits)}${suffix}`,
  );

  useEffect(() => {
    if (value === null || value === undefined || !Number.isFinite(value)) {
      setDisplay(fallback);
      return;
    }
    const sp = springRef.current;
    sp.target = value;
    let rafId: number | null = null;
    let lastMs = 0;

    const tick = (nowMs: number) => {
      const dtSec = lastMs > 0 ? Math.min((nowMs - lastMs) / 1000, 0.05) : 0.016;
      lastMs = nowMs;
      const moving = stepSpring(sp, dtSec, 150, Math.pow(10, -digits - 1));
      setDisplay(`${sp.value.toFixed(digits)}${suffix}`);
      if (moving && document.visibilityState === 'visible') {
        rafId = window.requestAnimationFrame(tick);
      } else if (!moving) {
        setDisplay(`${value.toFixed(digits)}${suffix}`);
      }
    };
    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [value, digits, suffix, fallback]);

  return <span className={`tnum ${className}`}>{display}</span>;
}
