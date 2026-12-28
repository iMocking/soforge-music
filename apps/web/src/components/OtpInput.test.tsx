import { createRef, useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { OtpInput, type OtpInputHandle } from './OtpInput';

function Harness({
  initial = '',
  onComplete,
  invalid,
  disabled,
  size,
  exposeRef,
}: {
  initial?: string;
  onComplete?: (code: string) => void;
  invalid?: boolean;
  disabled?: boolean;
  size?: 'md' | 'sm';
  exposeRef?: React.RefObject<OtpInputHandle | null>;
}) {
  const [value, setValue] = useState(initial);
  return (
    <div>
      <OtpInput
        ref={exposeRef}
        id="tOtp"
        idPrefix="t"
        value={value}
        onChange={setValue}
        onComplete={onComplete}
        invalid={invalid}
        disabled={disabled}
        size={size}
      />
      <output data-testid="value">{value}</output>
      <button type="button" data-testid="reset" onClick={() => setValue('')}>
        清空
      </button>
      <button type="button" data-testid="fill" onClick={() => setValue('987654')}>
        回填
      </button>
    </div>
  );
}

function cell(index: number) {
  return document.querySelector<HTMLInputElement>(`#t${index + 1}`) as HTMLInputElement;
}

function typeAt(index: number, value: string) {
  /* maxLength=1 在真实输入时截断；这里模拟输入框收到的实际 value（多字符来自自动填充/输入法） */
  fireEvent.change(cell(index), { target: { value } });
}

describe('OtpInput', () => {
  it('渲染 6 格、可访问名与首格 one-time-code，尺寸与 aria 状态透传', () => {
    const { rerender } = render(<Harness size="sm" />);
    const group = screen.getByRole('group', { name: '验证码' });
    expect(group).toHaveAttribute('id', 'tOtp');
    expect(group).toHaveClass('otp', 'otp--sm');
    const cells = screen.getAllByRole('textbox');
    expect(cells).toHaveLength(6);
    cells.forEach((el, i) => {
      expect(el).toHaveAttribute('id', `t${i + 1}`);
      expect(el).toHaveAttribute('aria-label', `验证码第 ${i + 1} 位`);
      expect(el).toHaveAttribute('inputmode', 'numeric');
      expect(el).toHaveAttribute('maxlength', '1');
      expect(el).toHaveAttribute('placeholder', '·');
      expect(el).toHaveAttribute('autocomplete', i === 0 ? 'one-time-code' : 'off');
    });
    expect(group).not.toHaveAttribute('aria-invalid');
    expect(cells[0]).not.toHaveAttribute('aria-invalid');

    rerender(<Harness invalid disabled />);
    expect(screen.getByRole('group', { name: '验证码' })).toHaveAttribute('aria-invalid', 'true');
    const disabledCells = screen.getAllByRole('textbox');
    disabledCells.forEach((el) => {
      expect(el).toHaveAttribute('aria-invalid', 'true');
      expect(el).toBeDisabled();
    });
  });

  it('单格输入自动前进；多字符输入一次铺开并跳到最后一格', () => {
    const onComplete = vi.fn();
    render(<Harness onComplete={onComplete} />);

    cell(0).focus();
    typeAt(0, '1');
    expect(screen.getByTestId('value').textContent).toBe('1');
    expect(document.activeElement).toBe(cell(1));

    typeAt(1, '2');
    expect(screen.getByTestId('value').textContent).toBe('12');
    expect(document.activeElement).toBe(cell(2));
    expect(onComplete).not.toHaveBeenCalled();

    /* 多字符：从第 3 格起铺 3、4、5，焦点落到末格 */
    typeAt(2, '345');
    expect(screen.getByTestId('value').textContent).toBe('12345');
    expect([cell(0).value, cell(1).value, cell(2).value, cell(3).value, cell(4).value, cell(5).value]).toEqual([
      '1',
      '2',
      '3',
      '4',
      '5',
      '',
    ]);
    expect(document.activeElement).toBe(cell(5));
    expect(onComplete).not.toHaveBeenCalled();

    typeAt(5, '6');
    expect(screen.getByTestId('value').textContent).toBe('123456');
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith('123456');
  });

  it('输入法把旧值拼在新值前（如 23）时剥掉旧值只认新增', () => {
    render(<Harness initial="12" />);
    cell(1).focus();
    fireEvent.change(cell(1), { target: { value: '23' } });
    /* 本格旧值 2 去掉后只新增 3，结果 13 且聚焦向下一格；不会把 2 再写一遍也不会跳到第四格 */
    expect(screen.getByTestId('value').textContent).toBe('13');
    expect(document.activeElement).toBe(cell(2));
  });

  it('非数字被过滤，>6 位截断到 6 位', () => {
    const onComplete = vi.fn();
    render(<Harness onComplete={onComplete} />);

    typeAt(0, 'a');
    expect(screen.getByTestId('value').textContent).toBe('');
    expect(cell(0).value).toBe('');

    /* 多字符里夹带非数字：仍只取数字并自动前进 */
    fireEvent.change(cell(0), { target: { value: '1a2b3' } });
    expect(screen.getByTestId('value').textContent).toBe('123');
    expect([cell(0).value, cell(1).value, cell(2).value]).toEqual(['1', '2', '3']);
    expect(document.activeElement).toBe(cell(3));
    expect(onComplete).not.toHaveBeenCalled();

    /* 从首格一次灌 8 位：截断 6 位并触发 onComplete */
    fireEvent.change(cell(0), { target: { value: '98765432' } });
    expect(screen.getByTestId('value').textContent).toBe('987654');
    expect([cell(0).value, cell(5).value]).toEqual(['9', '4']);
    expect(onComplete).toHaveBeenCalledWith('987654');
  });

  it('Backspace 先清当前格，当前格已空时回退清前一格并聚焦', () => {
    render(<Harness initial="123456" />);

    cell(2).focus();
    fireEvent.keyDown(cell(2), { key: 'Backspace' });
    expect(screen.getByTestId('value').textContent).toBe('12456');
    expect(cell(2).value).toBe('');
    expect(document.activeElement).toBe(cell(2));

    fireEvent.keyDown(cell(2), { key: 'Backspace' });
    expect(screen.getByTestId('value').textContent).toBe('1456');
    expect(cell(1).value).toBe('');
    expect(document.activeElement).toBe(cell(1));

    /* 首格有值先清本格；首格已空时按退格无副作用且焦点不动 */
    fireEvent.keyDown(cell(0), { key: 'Backspace' });
    expect(cell(0).value).toBe('');
    expect(screen.getByTestId('value').textContent).toBe('456');
    expect(document.activeElement).toBe(cell(1));
    cell(0).focus();
    fireEvent.keyDown(cell(0), { key: 'Backspace' });
    expect(screen.getByTestId('value').textContent).toBe('456');
    expect(document.activeElement).toBe(cell(0));
  });

  it('Delete 只清当前格且不移动焦点；方向键在边界夹紧', () => {
    render(<Harness initial="123456" />);

    cell(3).focus();
    fireEvent.keyDown(cell(3), { key: 'Delete' });
    expect(screen.getByTestId('value').textContent).toBe('12356');
    expect(cell(3).value).toBe('');
    expect(document.activeElement).toBe(cell(3));

    fireEvent.keyDown(cell(3), { key: 'Delete' });
    expect(screen.getByTestId('value').textContent).toBe('12356');

    cell(0).focus();
    fireEvent.keyDown(cell(0), { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(cell(0));
    fireEvent.keyDown(cell(0), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(cell(1));

    cell(5).focus();
    fireEvent.keyDown(cell(5), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(cell(5));
    fireEvent.keyDown(cell(5), { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(cell(4));
  });

  it('粘贴整段验证码（含空格/非数字）铺满 6 格、触发 onComplete 并聚焦末格', () => {
    const onComplete = vi.fn();
    render(<Harness onComplete={onComplete} />);
    const clipboardData = { getData: vi.fn(() => '12a-34 56') };
    fireEvent.paste(cell(0), { clipboardData });

    expect(clipboardData.getData).toHaveBeenCalledWith('text');
    expect(screen.getByTestId('value').textContent).toBe('123456');
    expect([cell(0).value, cell(5).value]).toEqual(['1', '6']);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith('123456');
    expect(document.activeElement).toBe(cell(5));

    /* 纯非数字粘贴不拦截也不改值 */
    fireEvent.paste(cell(2), { clipboardData: { getData: () => 'abc' } });
    expect(screen.getByTestId('value').textContent).toBe('123456');
    expect(onComplete).toHaveBeenCalledTimes(1);

    /* 空剪贴板不拦截 */
    fireEvent.paste(cell(2), { clipboardData: { getData: () => '' } });
    expect(screen.getByTestId('value').textContent).toBe('123456');
  });

  it('外部改值（清空/回填）重铺格子；聚焦时全选', () => {
    render(<Harness initial="123" />);
    expect([cell(0).value, cell(1).value, cell(2).value, cell(3).value]).toEqual(['1', '2', '3', '']);

    fireEvent.click(screen.getByTestId('reset'));
    expect([cell(0).value, cell(5).value]).toEqual(['', '']);

    fireEvent.click(screen.getByTestId('fill'));
    expect([cell(0).value, cell(5).value]).toEqual(['9', '4']);
    expect(screen.getByTestId('value').textContent).toBe('987654');

    cell(2).focus();
    expect(cell(2).selectionStart).toBe(0);
    expect(cell(2).selectionEnd).toBe(1);
  });

  it('命令式句柄 focusFirst / focus(index) 可在越界时夹紧', () => {
    const ref = createRef<OtpInputHandle>();
    render(<Harness exposeRef={ref} />);

    ref.current?.focusFirst();
    expect(document.activeElement).toBe(cell(0));
    ref.current?.focus(3);
    expect(document.activeElement).toBe(cell(3));
    ref.current?.focus(99);
    expect(document.activeElement).toBe(cell(5));
    ref.current?.focus(-4);
    expect(document.activeElement).toBe(cell(0));
  });
});
