import type { ButtonHTMLAttributes } from 'react';

/** Keep the native disabled button inert, but let keyboard users discover why. */
export function TooltipButton(props: ButtonHTMLAttributes<HTMLButtonElement> & {
  'data-tooltip'?: string;
}) {
  const text = props['data-tooltip'];
  if (!props.disabled || !text) return <button {...props} />;
  return (
    <span
      className="disabled-tooltip"
      tabIndex={0}
      role="group"
      aria-label={props['aria-label'] ?? (typeof props.children === 'string' ? props.children : undefined)}
      data-tooltip-help
      data-tooltip={text}
    >
      <button {...props} data-tooltip={undefined} />
    </span>
  );
}
