import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { ContainerUse } from '../model/pods';
import { Pods } from './Pods';

const cart = (memoryShare: number): ContainerUse[] => [{ container: 'cart', memory: 1000, memoryShare }];
const isOpen = () => screen.getByRole('button', { name: /Pods/ }).getAttribute('aria-expanded') === 'true';

describe('Pods', () => {
  it('is closed for a healthy service, with the memory next to the title', () => {
    render(<Pods containers={cart(0.11)} />);
    expect(isOpen()).toBe(false);
    expect(screen.getByText('memory 11 % of the limit')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Pods/ }));
    expect(isOpen()).toBe(true);
  });

  it('opens by itself for a problem, and stays open when the problem ends', () => {
    const { rerender } = render(<Pods containers={[]} />);
    expect(screen.queryByText('Pods')).toBeNull();
    rerender(<Pods containers={cart(0.95)} />);
    expect(isOpen()).toBe(true);
    rerender(<Pods containers={cart(0.2)} />);
    expect(isOpen()).toBe(true);
  });
});
