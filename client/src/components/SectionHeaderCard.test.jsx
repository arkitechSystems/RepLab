import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import SectionHeaderCard, { sectionKind } from './SectionHeaderCard';

describe('SectionHeaderCard', () => {
  it('works out the icon from the name', () => {
    expect(sectionKind('WARM UP')).toBe('warm_up');
    expect(sectionKind('Rest-Pause sets')).toBe('rest_pause');
    expect(sectionKind('Rest day')).toBe('default');
    expect(sectionKind('Main lifts')).toBe('default');
  });

  it('shows the name, notes and action, without the old "Section" label', () => {
    render(<SectionHeaderCard name="Warm Up" notes="Go light" action={<button>Edit</button>} />);
    expect(screen.getByText('Warm Up')).toBeInTheDocument();
    expect(screen.getByText('Go light')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.queryByText('Section')).toBeNull();
  });

  it('passes pointer handlers and style to the root (long-press editing)', () => {
    const onPointerDown = vi.fn();
    const { container } = render(<SectionHeaderCard name="Abs" onPointerDown={onPointerDown} style={{ cursor: 'pointer' }} />);
    fireEvent.pointerDown(screen.getByText('Abs'));
    expect(onPointerDown).toHaveBeenCalledTimes(1);
    expect(container.firstChild.style.cursor).toBe('pointer');
  });

  it('uses dark text on the light page', () => {
    render(<SectionHeaderCard name="Abs" notes="Slow" light />);
    expect(screen.getByText('Abs').style.color).toBe('rgb(20, 18, 16)');
    expect(screen.getByText('Slow').style.color).toBe('rgba(20, 18, 16, 0.62)');
  });
});
