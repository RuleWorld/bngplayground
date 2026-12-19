import React from 'react';

interface FIMHeatmapProps {
  correlations: number[][];
  paramNames: string[];
  cellSize?: number;
  ariaLabel?: string;
  normalizeScale?: boolean;
}

export const FIMHeatmap: React.FC<FIMHeatmapProps> = ({
  correlations,
  paramNames,
  cellSize = 30,
  ariaLabel = 'FIM heatmap',
  normalizeScale = false,
}) => {
  const n = paramNames.length;
  const marginLeft = 100;
  const marginTop = 120;
  const width = n * cellSize + marginLeft + 20;
  const height = n * cellSize + marginTop + 20;

  const maxAbs = normalizeScale
    ? Math.max(
        1e-12,
        ...correlations.flatMap((row) => row.map((v) => (Number.isFinite(v) ? Math.abs(v) : 0))),
      )
    : 1;

  const colorFor = (v: number) => {
    if (!Number.isFinite(v)) return 'rgba(148, 163, 184, 0.25)';
    // Blue for negative, Red for positive, White near 0
    const scaled = normalizeScale ? Math.log1p(Math.abs(v)) / Math.log1p(maxAbs) : Math.abs(v);
    const intensity = Math.min(1, scaled);
    if (v > 0) {
      return `rgba(220, 38, 38, ${intensity})`;
    }
    return `rgba(37, 99, 235, ${intensity})`;
  };

  const formatCellValue = (val: number) => {
    if (!Number.isFinite(val)) return 'NaN';
    if (normalizeScale) return val.toExponential(3);
    return val.toFixed(3);
  };

  return (
    <svg width={width} height={height} role="img" aria-label={ariaLabel}>
      {/* Increased top margin to 120 to accommodate rotated labels */}
      <g transform="translate(100, 120)">
        {correlations.map((row, i) =>
          row.map((val, j) => (
            <g key={`${i}-${j}`}>
              <rect
                x={j * cellSize}
                y={i * cellSize}
                width={cellSize}
                height={cellSize}
                fill={colorFor(val)}
                stroke="#eee"
              />
              <title>{`${paramNames[i]} vs ${paramNames[j]}: ${formatCellValue(val)}`}</title>
            </g>
          ))
        )}
        {/* Axis labels */}
        {paramNames.map((p, j) => (
          <text 
            key={`x-${j}`} 
            x={0} 
            y={0} 
            transform={`translate(${j * cellSize + cellSize / 2}, -10) rotate(-90)`}
            fontSize={10} 
            textAnchor="start"
            fill="currentColor"
            className="text-slate-700 dark:text-slate-300"
          >
            {p}
          </text>
        ))}
        {paramNames.map((p, i) => (
          <text 
            key={`y-${i}`} 
            x={-8} 
            y={i * cellSize + cellSize / 2} 
            fontSize={10} 
            textAnchor="end" 
            dominantBaseline="middle"
            fill="currentColor"
            className="text-slate-700 dark:text-slate-300"
          >
            {p}
          </text>
        ))}
      </g>
    </svg>
  );
};

