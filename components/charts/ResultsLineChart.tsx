import React, { useMemo } from 'react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceArea } from 'recharts';
import { CHART_COLORS } from '../../src/utils/chartColors';
import { DEFAULT_MAX_CHART_POINTS, decimateChartData } from '../../src/utils/chartDecimation';
import type { CustomExpression } from '../ExpressionInputPanel';

export type ChartZoomDomain = {
  x1: number | 'dataMin';
  x2: number | 'dataMax';
  y1: number | 'dataMin';
  y2: number | 'dataMax';
};

interface TooltipEntry {
  name?: string;
  value?: number | string;
  color?: string;
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: TooltipEntry[];
  label?: number | string;
  xAxisLabel: string;
  formatAxisValue: (value: number, axis: 'x' | 'y') => string;
}

const ResultsChartTooltip: React.FC<CustomTooltipProps> = ({
  active,
  payload,
  label,
  xAxisLabel,
  formatAxisValue,
}) => {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="bg-white/95 dark:bg-slate-900/95 p-3 border border-slate-200 dark:border-slate-800 rounded-lg shadow-xl backdrop-blur-sm min-w-[160px] text-xs">
      <div className="text-[10px] font-bold text-slate-500 dark:text-slate-300 uppercase tracking-wider mb-2 border-b border-slate-100 dark:border-slate-800 pb-1">
        {xAxisLabel}: {typeof label === 'number' ? formatAxisValue(label, 'x') : label}
      </div>
      <div className="flex flex-col gap-1.5 max-h-64 overflow-y-auto pr-2 custom-scrollbar">
        {payload.map((entry, idx) => (
          <div key={idx} className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-1.5">
              <div className="w-2.5 h-2.5 rounded-sm" style={{ backgroundColor: entry.color }} />
              <span className="text-slate-700 dark:text-slate-300 font-medium">{entry.name}</span>
            </div>
            <span className="font-mono text-slate-900 dark:text-slate-100">
              {typeof entry.value === 'number' ? formatAxisValue(entry.value, 'y') : entry.value}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};

export interface ResultsLineChartProps {
  width: number;
  height: number;
  plotData: Record<string, number | string | null | undefined>[];
  chartMarginBottom: number;
  timeKey: string;
  xAxisLabel: string;
  yAxisLabel: string;
  yAxisScale: 'linear' | 'log';
  xDomain: readonly [number | 'dataMin', number | 'dataMax'];
  yDomain: readonly [number | 'dataMin', number | 'dataMax'];
  formatAxisValue: (value: number, axis: 'x' | 'y') => string;
  filteredSpecies: Array<{ name: string; colorIndex: number }>;
  expressions: CustomExpression[];
  visibleSpecies: Set<string>;
  highlightSet: Set<string>;
  selection: ChartZoomDomain | null;
  onMouseDown: (e: unknown) => void;
  onMouseMove: (e: unknown) => void;
  onMouseUp: () => void;
  onDoubleClick: () => void;
}

const ResultsLineChart: React.FC<ResultsLineChartProps> = React.memo(({
  width,
  height,
  plotData,
  chartMarginBottom,
  timeKey,
  xAxisLabel,
  yAxisLabel,
  yAxisScale,
  xDomain,
  yDomain,
  formatAxisValue,
  filteredSpecies,
  expressions,
  visibleSpecies,
  highlightSet,
  selection,
  onMouseDown,
  onMouseMove,
  onMouseUp,
  onDoubleClick,
}) => {
  // Decimate large trajectories on the visual chart layer while preserving exact
  // per-series min/max envelopes and full resolution when zoomed into a sub-window.
  const displayPlotData = useMemo(() => {
    const activeDataKeys: string[] = [];
    for (let i = 0; i < filteredSpecies.length; i++) {
      const name = filteredSpecies[i].name;
      if (visibleSpecies.has(name)) {
        activeDataKeys.push(yAxisScale === 'log' ? `__${name}` : name);
      }
    }
    for (let i = 0; i < expressions.length; i++) {
      const name = expressions[i].name;
      if (visibleSpecies.has(name)) {
        activeDataKeys.push(yAxisScale === 'log' ? `__${name}` : name);
      }
    }
    const zoomRange =
      typeof xDomain[0] === 'number' && typeof xDomain[1] === 'number'
        ? ([xDomain[0], xDomain[1]] as const)
        : undefined;
    return decimateChartData(plotData, timeKey, activeDataKeys, DEFAULT_MAX_CHART_POINTS, zoomRange);
  }, [expressions, filteredSpecies, plotData, timeKey, visibleSpecies, xDomain, yAxisScale]);

  // Disable SVG path animations on large datasets to avoid Recharts render thrashing
  const shouldAnimate = displayPlotData.length <= 500 && filteredSpecies.length + expressions.length <= 12;

  return (
    <LineChart
      width={width}
      height={height}
      data={displayPlotData}
      margin={{ top: 10, right: 20, left: 12, bottom: chartMarginBottom }}
      onMouseDown={onMouseDown}
      onMouseMove={onMouseMove}
      onMouseUp={onMouseUp}
      onDoubleClick={onDoubleClick}
    >
      <CartesianGrid strokeDasharray="3 3" stroke="currentColor" strokeOpacity={0.15} vertical={false} />
      <XAxis
        dataKey={timeKey}
        label={{ value: xAxisLabel, position: 'bottom', offset: 12, fill: 'currentColor', fontSize: 13, fontWeight: 'bold' }}
        type="number"
        scale="linear"
        domain={[xDomain[0], xDomain[1]]}
        allowDataOverflow={true}
        allowDecimals={true}
        tickCount={7}
        tickMargin={6}
        tick={{ fontSize: 11, fill: 'currentColor' }}
        tickLine={{ stroke: 'currentColor', strokeOpacity: 0.5 }}
        axisLine={{ stroke: 'currentColor', strokeOpacity: 0.5 }}
        tickFormatter={(value) => {
          if (typeof value !== 'number') return value;
          return formatAxisValue(value, 'x');
        }}
      />
      <YAxis
        label={{ value: yAxisLabel, angle: -90, position: 'insideLeft', fill: 'currentColor', fontSize: 13, fontWeight: 'bold', offset: 6, style: { textAnchor: 'middle' } }}
        width={74}
        scale="linear"
        domain={[yDomain[0], yDomain[1]]}
        allowDataOverflow={true}
        allowDecimals={true}
        tickCount={6}
        tick={{ fontSize: 11, fill: 'currentColor' }}
        tickLine={{ stroke: 'currentColor', strokeOpacity: 0.5 }}
        axisLine={{ stroke: 'currentColor', strokeOpacity: 0.5 }}
        tickFormatter={(value) => {
          if (typeof value !== 'number') return value;
          return formatAxisValue(value, 'y');
        }}
      />
      <Tooltip
        content={
          <ResultsChartTooltip
            xAxisLabel={xAxisLabel}
            formatAxisValue={formatAxisValue}
          />
        }
      />

      {filteredSpecies.map(({ name: speciesName, colorIndex }) => (
        <Line
          key={speciesName}
          type="monotone"
          dataKey={yAxisScale === 'log' ? `__${speciesName}` : speciesName}
          name={speciesName}
          stroke={CHART_COLORS[colorIndex % CHART_COLORS.length]}
          strokeWidth={highlightSet.has(speciesName) ? 3 : 1.5}
          dot={false}
          hide={!visibleSpecies.has(speciesName)}
          strokeOpacity={highlightSet.size === 0 || highlightSet.has(speciesName) ? 1 : 0.15}
          animationDuration={1500}
          animationEasing="ease-out"
          isAnimationActive={shouldAnimate}
        />
      ))}
      {expressions.map((expr) => (
        <Line
          key={expr.id}
          type="monotone"
          dataKey={yAxisScale === 'log' ? `__${expr.name}` : expr.name}
          name={expr.name}
          stroke={expr.color}
          strokeWidth={highlightSet.has(expr.name) ? 3 : 2}
          strokeDasharray="5 3"
          dot={false}
          hide={!visibleSpecies.has(expr.name)}
          strokeOpacity={highlightSet.size === 0 || highlightSet.has(expr.name) ? 1 : 0.15}
          isAnimationActive={shouldAnimate}
          animationDuration={1500}
          animationEasing="ease-out"
        />
      ))}
      {selection && (
        <ReferenceArea
          x1={selection.x1}
          x2={selection.x2}
          strokeOpacity={0.3}
          fill="#3b82f6"
          fillOpacity={0.1}
        />
      )}
    </LineChart>
  );
});
ResultsLineChart.displayName = 'ResultsLineChart';

export default ResultsLineChart;
