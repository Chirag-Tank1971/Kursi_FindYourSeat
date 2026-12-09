'use client';

import { useEffect, useId, useState } from 'react';

export function LocationCombobox({ label, value, onChange, options, placeholder }: { label: string; value: string; onChange: (value: string) => void; options: string[]; placeholder: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const filtered = options.filter(option => option.toLocaleLowerCase('en-IN').includes(value.trim().toLocaleLowerCase('en-IN')));
  useEffect(() => {
    if (open && active >= 0) document.getElementById(`${id}-option-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, id, open]);
  const select = (option: string) => { onChange(option); setOpen(false); setActive(-1); };
  return <div className="location-combobox" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) { setOpen(false); setActive(-1); } }}>
    <label htmlFor={id}>{label}</label>
    <div className="location-input-wrap">
      <input id={id} role="combobox" aria-autocomplete="list" aria-expanded={open && filtered.length > 0} aria-controls={`${id}-list`} aria-activedescendant={open && active >= 0 && filtered[active] ? `${id}-option-${active}` : undefined} autoComplete="off" required minLength={2} maxLength={80} value={value} placeholder={placeholder}
        onFocus={() => { setOpen(true); setActive(-1); }}
        onChange={event => { onChange(event.target.value); setOpen(true); setActive(-1); }}
        onKeyDown={event => {
          if (event.key === 'ArrowDown' && filtered.length) { event.preventDefault(); setOpen(true); setActive(current => Math.min(current + 1, filtered.length - 1)); }
          else if (event.key === 'ArrowUp' && filtered.length) { event.preventDefault(); setOpen(true); setActive(current => current < 0 ? filtered.length - 1 : Math.max(0, current - 1)); }
          else if (event.key === 'Enter' && open && active >= 0 && filtered[active]) { event.preventDefault(); select(filtered[active]); }
          else if (event.key === 'Escape' && open) { event.preventDefault(); setOpen(false); setActive(-1); }
        }} />
      <span className="location-chevron" aria-hidden="true">⌄</span>
    </div>
    {open && filtered.length > 0 && <ul id={`${id}-list`} className="location-options" role="listbox" aria-label={`${label} suggestions`}>
      {filtered.map((option, index) => <li key={option} id={`${id}-option-${index}`} role="option" aria-selected={index === active} onMouseDown={event => event.preventDefault()} onClick={() => select(option)} onMouseMove={() => setActive(index)}>{option}</li>)}
    </ul>}
  </div>;
}
