export const BUMP_CHART_TOOLTIP_DELAY_MS = 250;

/** Clicks inside these do their own action; a click anywhere else on a lineage pins it. */
export const BUMP_CHART_ACTION_SELECTOR =
  'a:not(.bump-chart-item-link--inert), button, [role="button"], summary, ' +
  '.bump-chart-item-link:not(.bump-chart-item-link--inert)';

export { attachTooltips as attachBumpChartTooltips } from '../../lib/tooltips';
