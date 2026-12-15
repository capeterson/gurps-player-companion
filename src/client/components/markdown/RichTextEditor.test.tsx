import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { RichTextEditor } from './RichTextEditor.tsx';

describe('RichTextEditor — markdown safety and round trips', () => {
  it('keeps raw HTML source inert in preview and when switching editor modes', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const canary = '<img src=x onerror="window.__markdownCanary = 1"> café 東京 مرحبا 🐉';
    const { container } = render(
      <RichTextEditor value="safe" onChange={onChange} aria-label="Adventure body" />,
    );

    await user.click(screen.getByRole('button', { name: 'Edit raw markdown' }));
    const source = screen.getByRole('textbox', { name: 'Adventure body' });
    fireEvent.change(source, { target: { value: canary } });

    await user.click(container.querySelector('.rich-text-preview summary') as HTMLElement);
    const preview = container.querySelector('.rich-text-preview .markdown-body');
    await waitFor(() => expect(preview).toBeVisible());
    await waitFor(() => expect(preview?.textContent).toContain(canary));
    expect(preview?.querySelector('img, script, svg, iframe')).toBeNull();
    expect(preview?.querySelector('[onerror]')).toBeNull();
    expect(onChange).toHaveBeenLastCalledWith(canary);
    const previewTextBeforeModeSwitch = preview?.textContent?.replace(/\s+/g, ' ').trim();

    await user.click(screen.getByRole('button', { name: 'Back to rich text' }));
    const richSurface = container.querySelector<HTMLElement>('[contenteditable="true"]');
    await waitFor(() => expect(richSurface).toBeVisible());
    await waitFor(() => expect(richSurface?.textContent).toContain(canary));
    expect(richSurface?.querySelector('img, script, svg, iframe')).toBeNull();
    expect(richSurface?.querySelector('[onerror]')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Edit raw markdown' }));
    await user.click(container.querySelector('.rich-text-preview summary') as HTMLElement);
    const updatedPreview = container.querySelector('.rich-text-preview .markdown-body');
    await waitFor(() => expect(updatedPreview).toBeVisible());
    await waitFor(() =>
      expect(updatedPreview?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
        previewTextBeforeModeSwitch,
      ),
    );
    expect(updatedPreview?.querySelector('img, script, svg, iframe, [onerror]')).toBeNull();
  });

  it('round-trips ordinary punctuation, Unicode, formatting, and safe links', async () => {
    const user = userEvent.setup();
    const value =
      'Quoted "text", café 東京 مرحبا 🐉 & ampersands\\slash —\n\n**strong** and [safe](https://example.com)';
    const { container } = render(
      <RichTextEditor value={value} onChange={() => undefined} aria-label="Description" />,
    );

    await user.click(screen.getByRole('button', { name: 'Edit raw markdown' }));
    await user.click(container.querySelector('.rich-text-preview summary') as HTMLElement);
    const preview = container.querySelector('.rich-text-preview .markdown-body');
    await waitFor(() => expect(preview).toBeVisible());
    await waitFor(() => expect(preview?.textContent).toContain('café 東京 مرحبا 🐉'));
    const visibleText = preview?.textContent?.replace(/\s+/g, ' ').trim();
    expect(preview?.querySelector('a')?.getAttribute('href')).toBe('https://example.com');

    await user.click(screen.getByRole('button', { name: 'Back to rich text' }));
    await user.click(screen.getByRole('button', { name: 'Edit raw markdown' }));
    await user.click(container.querySelector('.rich-text-preview summary') as HTMLElement);
    const updatedPreview = container.querySelector('.rich-text-preview .markdown-body');
    await waitFor(() => expect(updatedPreview).toBeVisible());
    await waitFor(() =>
      expect(updatedPreview?.textContent?.replace(/\s+/g, ' ').trim()).toBe(visibleText),
    );
    expect(updatedPreview?.querySelector('a')?.getAttribute('href')).toBe('https://example.com');
  });

  it('preserves GFM tables in source mode when loading, editing, and opening preview', async () => {
    const user = userEvent.setup();
    const value = [
      '| Participant | Observation |',
      '| --- | --- |',
      '| Scout | The eastern gate is open |',
    ].join('\n');
    const onChange = vi.fn();
    const { container } = render(
      <RichTextEditor value={value} onChange={onChange} aria-label="Adventure body" />,
    );

    const source = screen.getByRole('textbox', { name: 'Adventure body' });
    expect(source).toHaveValue(value);
    expect(screen.getByRole('status')).toHaveTextContent(
      'This entry has a table. Edit it in Markdown mode to keep the table.',
    );
    expect(screen.getByRole('button', { name: 'Rich text unavailable for tables' })).toBeDisabled();

    const edited = `${value}\n| Healer | The party is ready |`;
    fireEvent.change(source, { target: { value: edited } });
    expect(onChange).toHaveBeenLastCalledWith(edited);

    await user.click(container.querySelector('.rich-text-preview summary') as HTMLElement);
    const preview = container.querySelector('.rich-text-preview .markdown-body');
    await waitFor(() => expect(preview).toBeVisible());
    expect(preview?.querySelectorAll('table tr')).toHaveLength(3);
    expect(preview?.textContent).toContain('The party is ready');
    expect(source).toHaveValue(edited);
  });

  it('locks rich mode when a table is entered in source and unlocks after removal', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { container } = render(
      <RichTextEditor value="An observation." onChange={onChange} aria-label="Adventure body" />,
    );
    await user.click(screen.getByRole('button', { name: 'Edit raw markdown' }));

    const value = [
      'An observation.',
      '',
      '| Participant | Observation |',
      '| --- | --- |',
      '| Scout | The eastern gate is open |',
    ].join('\n');
    const source = screen.getByRole('textbox', { name: 'Adventure body' });
    fireEvent.change(source, { target: { value } });
    expect(source).toHaveValue(value);
    expect(onChange).toHaveBeenLastCalledWith(value);
    expect(screen.getByRole('button', { name: 'Rich text unavailable for tables' })).toBeDisabled();

    const withoutTable = 'An observation.\n\nThe eastern gate is open.';
    fireEvent.change(source, { target: { value: withoutTable } });
    const richToggle = screen.getByRole('button', { name: 'Back to rich text' });
    expect(richToggle).toBeEnabled();
    await user.click(richToggle);
    await waitFor(() =>
      expect(container.querySelector('.rich-text-surface')).toHaveTextContent(
        'The eastern gate is open.',
      ),
    );
  });
});

describe('RichTextEditor — link dialog and source toolbar', () => {
  afterEach(() => vi.unstubAllGlobals());

  beforeAll(() => {
    // happy-dom's <dialog> has no modal behaviour; mirror it with the open attribute.
    HTMLDialogElement.prototype.showModal = function () {
      this.setAttribute('open', '');
    };
    HTMLDialogElement.prototype.close = function () {
      this.removeAttribute('open');
    };
  });

  async function openSource(value: string, onChange = vi.fn()) {
    const user = userEvent.setup();
    // happy-dom defines no window.prompt; install a spy so any call is caught.
    const prompt = vi.fn();
    vi.stubGlobal('prompt', prompt);
    render(<RichTextEditor value={value} onChange={onChange} aria-label="Body" />);
    await user.click(screen.getByRole('button', { name: 'Edit raw markdown' }));
    const source = screen.getByRole('textbox', { name: 'Body' }) as HTMLTextAreaElement;
    return { user, onChange, source, prompt };
  }

  it('links the raw selection through a themed dialog, never window.prompt', async () => {
    const { user, onChange, source, prompt } = await openSource('hello world');
    source.setSelectionRange(0, 5);
    await user.click(screen.getByRole('button', { name: 'Link' }));

    const dialog = screen.getByRole('dialog', { name: 'Add link' });
    expect(screen.getByLabelText('Text to display')).toHaveValue('hello');
    const address = screen.getByLabelText('Link address');
    await user.clear(address);
    await user.type(address, 'example.com');
    expect(screen.queryByRole('button', { name: 'Remove link' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Apply' }));

    expect(onChange).toHaveBeenLastCalledWith('[hello](https://example.com) world');
    expect(source).toHaveValue('[hello](https://example.com) world');
    expect(dialog).not.toHaveAttribute('open');
    expect(prompt).not.toHaveBeenCalled();
  });

  it('rejects unsafe addresses inline and leaves the text untouched; Cancel closes', async () => {
    const { user, onChange, source } = await openSource('hello');
    source.setSelectionRange(0, 5);
    await user.click(screen.getByRole('button', { name: 'Link' }));
    const address = screen.getByLabelText('Link address');
    await user.clear(address);
    await user.type(address, 'javascript:alert(1){enter}');

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Use an http, https, mailto or tel address.',
    );
    expect(address).toHaveAttribute('aria-invalid', 'true');
    expect(onChange).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(document.querySelector('dialog')).not.toHaveAttribute('open');
    expect(source).toHaveValue('hello');
  });

  it('restores the raw selection after Cancel even if closing collapsed it', async () => {
    const { user, source } = await openSource('hello world');
    source.setSelectionRange(0, 5);
    await user.click(screen.getByRole('button', { name: 'Link' }));
    // The browser collapses the selection when focus returns to the textarea.
    source.setSelectionRange(0, 0);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(source.selectionEnd).toBe(5));
    expect(source.selectionStart).toBe(0);
    expect(source).toHaveValue('hello world');
  });

  it('edits and removes an existing raw link from the caret inside it', async () => {
    const { user, onChange, source } = await openSource('a [site](https://old.example) b');
    source.setSelectionRange(5, 5);
    await user.click(screen.getByRole('button', { name: 'Link' }));

    expect(screen.getByRole('dialog', { name: 'Edit link' })).toBeInTheDocument();
    expect(screen.getByLabelText('Link address')).toHaveValue('https://old.example');
    expect(screen.getByLabelText('Text to display')).toHaveValue('site');
    await user.click(screen.getByRole('button', { name: 'Remove link' }));
    expect(onChange).toHaveBeenLastCalledWith('a site b');
    expect(source).toHaveValue('a site b');
  });

  it('formats the raw selection from the toolbar and keeps it selected', async () => {
    const { user, onChange, source } = await openSource('a word b');
    expect(screen.getByRole('button', { name: 'Bold' })).toBeEnabled();
    source.setSelectionRange(2, 6);
    await user.click(screen.getByRole('button', { name: 'Bold' }));
    expect(onChange).toHaveBeenLastCalledWith('a **word** b');
    expect(source.selectionStart).toBe(4);
    expect(source.selectionEnd).toBe(8);
    await user.click(screen.getByRole('button', { name: 'Bold' }));
    expect(source).toHaveValue('a word b');
  });

  it('gives both surfaces the same accessible name and id', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <div>
        <span id="body-label">Entry body</span>
        <RichTextEditor
          value="x"
          onChange={() => undefined}
          id="body"
          aria-labelledby="body-label"
        />
      </div>,
    );
    const rich = await waitFor(() => {
      const el = container.querySelector<HTMLElement>('[contenteditable="true"]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(rich).toHaveAttribute('id', 'body');
    expect(rich).toHaveAttribute('aria-labelledby', 'body-label');
    await user.click(screen.getByRole('button', { name: 'Edit raw markdown' }));
    const source = screen.getByRole('textbox', { name: 'Entry body' });
    expect(source).toHaveAttribute('id', 'body');
  });

  it('passes Escape from the editing surface only, never from the toolbar', async () => {
    const user = userEvent.setup();
    const onKeyDown = vi.fn();
    render(
      <RichTextEditor
        value="safe"
        onChange={() => undefined}
        onKeyDown={onKeyDown}
        aria-label="Notes"
      />,
    );
    const bold = screen.getByRole('button', { name: 'Bold' });
    bold.focus();
    await user.keyboard('{Escape}');
    expect(onKeyDown).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Edit raw markdown' }));
    await user.click(screen.getByRole('textbox', { name: 'Notes' }));
    await user.keyboard('{Escape}');
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(onKeyDown.mock.calls[0]?.[0].key).toBe('Escape');
  });
});
