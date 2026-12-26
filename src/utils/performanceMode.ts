export type PerformanceMode = 'smooth' | 'ultra';

// No user switch: every device keeps the full glass lighting.
if (typeof document !== 'undefined') {
  document.documentElement.dataset.perfMode = 'ultra';
  document.documentElement.classList.remove('perf-smooth');
  document.documentElement.classList.add('perf-ultra');
}

export function usePerformanceMode(): { mode: PerformanceMode; isSmooth: boolean } {
  return { mode: 'ultra', isSmooth: false };
}
