import { useId, useState } from 'react';

export function InfoTip({
  text,
  label,
  align = 'start',
}: {
  text: string;
  label?: string;
  align?: 'start' | 'end';
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [pinned, setPinned] = useState(false);
  const open = hovered || focused || pinned;
  const tipId = useId();

  return (
    <span
      className="info-tip-wrap"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setFocused(false);
          setPinned(false);
        }
      }}
    >
      <button
        type="button"
        className="info-tip-btn"
        aria-label={label ?? text}
        aria-expanded={open}
        aria-describedby={open ? tipId : undefined}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setPinned((prev) => !prev);
        }}
        onFocus={() => setFocused(true)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            setHovered(false);
            setFocused(false);
            setPinned(false);
          }
        }}
      >
        ?
      </button>
      {open && (
        <span
          id={tipId}
          role="tooltip"
          className={`info-tip-popover ${align === 'end' ? 'info-tip-end' : ''}`}
        >
          {text}
        </span>
      )}
    </span>
  );
}
