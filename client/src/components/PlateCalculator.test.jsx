import { describe, it, expect, vi, afterEach, beforeAll } from 'vitest';
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import PlateCalculatorPage from '../pages/PlateCalculator';
import PlateCalculatorModal from './PlateCalculatorModal';

beforeAll(() => { globalThis.IntersectionObserver ??= class { observe() {} disconnect() {} }; });
afterEach(cleanup);

const page = () => { render(<MemoryRouter><PlateCalculatorPage /></MemoryRouter>); return within(document.body); };
const popup = (props) => { render(<PlateCalculatorModal open onClose={vi.fn()} {...props} />); return within(screen.getByRole('dialog')); };
const weight = (ui) => ui.getByRole('spinbutton').value;
const calculatorButtons = (ui) => ui.getAllByRole('button').map((b) => b.getAttribute('aria-label') || b.textContent.trim())
  .filter((t) => !/^(Back|Close|Cancel|Use .*)$/.test(t));

describe('plate calculator', () => {
  it('offers the same buttons in Utilities and in a workout', () => {
    const inUtilities = calculatorButtons(page());
    cleanup();
    expect(calculatorButtons(popup())).toEqual(inUtilities);
    expect(inUtilities).toEqual(expect.arrayContaining(['Barbell', 'Preload', 'Machine']));
  });

  it.each([['Utilities', page], ['a workout', popup]])('works the same in %s', (_, open) => {
    const ui = open();
    fireEvent.change(ui.getByRole('spinbutton'), { target: { value: '135' } });
    fireEvent.click(ui.getByRole('button', { name: 'Preload' })); // one 45, no bar
    expect(weight(ui)).toBe('45');
    fireEvent.click(ui.getByRole('button', { name: 'Machine' })); // a 45 each side, no bar
    expect(weight(ui)).toBe('90');
    fireEvent.click(ui.getByRole('button', { name: 'Barbell' }));
    expect(weight(ui)).toBe('135');
  });

  it('opens on the set\'s weight in a workout and hands the new one back', () => {
    const onUse = vi.fn();
    const ui = popup({ preloadWeight: 185, onUse });
    expect(weight(ui)).toBe('185');
    fireEvent.click(ui.getByRole('button', { name: 'Add 45 lb plate' }));
    fireEvent.click(ui.getByRole('button', { name: 'Use 275 lbs' }));
    expect(onUse).toHaveBeenCalledWith(275);
  });
});
