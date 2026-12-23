/**
 * <RichTextEditor> — WYSIWYG markdown editor backed by Tiptap.
 *
 * The source of truth exchanged with the parent is a **markdown string**
 * (the same format stored in `adventure_log_entries.body`). Tiptap edits
 * an in-memory ProseMirror document; `tiptap-markdown` serializes it to
 * markdown on every change and parses markdown back into the doc when
 * the parent pushes a new value.
 *
 * The formatting toolbar is always visible. Its trailing button toggles
 * between two editor surfaces of identical width:
 *
 *   - `'rich'`   — the Tiptap WYSIWYG surface (toolbar buttons active).
 *   - `'source'`  — a plain <textarea> bound to the raw markdown string,
 *                   wrapped to match the rich surface's outer box.
 *
 * Switching surfaces carries state across: rich -> source serializes the
 * current doc; source -> rich re-parses the textarea text. GFM tables stay
 * in source mode because tiptap-markdown cannot round-trip them. Neither
 * mode ever interprets raw HTML — Tiptap's markdown parser only honours
 * CommonMark/GFM syntax, and the rendered body downstream is sanitized
 * by <Markdown>. The editor never produces or persists HTML.
 */

import { Link as TiptapLink } from '@tiptap/extension-link';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Markdown as TiptapMarkdown } from 'tiptap-markdown';
import { containsGfmTableSyntax } from '../../../shared/markdown/markdownProcessor.ts';
import { LinkDialog, type LinkDialogValue } from './LinkDialog.tsx';
import { Markdown } from './Markdown.tsx';
import {
  type LinePrefix,
  type SourceEdit,
  applySourceLink,
  findSourceLink,
  removeSourceLink,
  toggleCodeFence,
  toggleInlineMarker,
  toggleLinePrefix,
} from './markdownSourceEdit.ts';

export type EditorMode = 'rich' | 'source';

export interface RichTextEditorProps {
  value: string;
  onChange: (markdown: string) => void;
  /** Fired when the editing surface (either mode) loses focus. Optional —
   * callers that autosave on blur (e.g. `useDraftField`) wire this up;
   * callers that save on explicit submit (e.g. the adventure log form)
   * can omit it. */
  onBlur?: () => void;
  /** Keydown from the editing surface itself (rich or source). Keys typed in
   * the toolbar, link dialog or preview never reach it, so autosaving callers
   * can pass `useDraftField`'s `inputProps.onKeyDown` to cancel on Escape. */
  onKeyDown?: (event: React.KeyboardEvent<HTMLElement>) => void;
  placeholder?: string;
  id?: string;
  className?: string;
  /** Accessible name applied to both the Tiptap surface (rich mode) and
   * the raw-markdown textarea (source mode) — neither has a `<label>`
   * association since the caller's visible label is typically a
   * non-associated `<span>`. */
  'aria-label'?: string;
  /** Visible label element id(s); applied to both surfaces like `aria-label`. */
  'aria-labelledby'?: string;
  /** Drives the `field-rollback-flash` keyframe (theme.css) on the
   * outer wrapper — pass through `useDraftField`'s `inputProps` flash
   * attributes for callers that autosave on blur. */
  'data-flashing'?: 'true' | 'false';
  'data-flash-parity'?: '0' | '1';
}

export function RichTextEditor({
  value,
  onChange,
  onBlur,
  onKeyDown,
  placeholder = "What happened, who acted, what's left to follow up on…",
  id,
  className,
  'data-flashing': dataFlashing,
  'data-flash-parity': dataFlashParity,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
}: RichTextEditorProps) {
  const [initialHasTable] = useState(() => containsGfmTableSyntax(value));
  const [mode, setMode] = useState<EditorMode>(() => (initialHasTable ? 'source' : 'rich'));
  // Raw-markdown buffer shown in source mode. Kept in state so the
  // <textarea> re-renders as the user types; mirrored into the editor
  // when switching back to rich mode.
  const [sourceText, setSourceText] = useState<string>(value);
  const [sourceHasGfmTable, setSourceHasGfmTable] = useState(initialHasTable);
  const sourceTextRef = useRef(sourceText);
  sourceTextRef.current = sourceText;

  // Ref so the editor (created once by useEditor) always calls the
  // latest onBlur without needing to be recreated when the caller's
  // callback identity changes across renders.
  const onBlurRef = useRef(onBlur);
  onBlurRef.current = onBlur;
  const sourceRef = useRef<HTMLTextAreaElement>(null);
  const [linkDialog, setLinkDialog] = useState<LinkDialogValue | null>(null);
  // Where a link edit applies. Rich: document positions. Source: text offsets.
  const linkTarget = useRef<{ from: number; to: number; original: string }>({
    from: 0,
    to: 0,
    original: '',
  });
  // Selection to restore in the textarea after a toolbar edit re-renders it.
  const [pendingSelection, setPendingSelection] = useState<{
    start: number;
    end: number;
  } | null>(null);

  const editor = useEditor({
    extensions: [
      StarterKit,
      // Link mark. tiptap-markdown serializes this to `[text](href)`
      // and rehype-sanitize (in the render pipeline) neutralizes any
      // dangerous protocol (`javascript:`, etc.) to a null href at
      // render time — so even a pasted malicious URL is safe downstream.
      // `openOnClick: false` keeps the WYSIWYG editable without
      // navigating away on an accidental click.
      TiptapLink.configure({
        openOnClick: false,
        autolink: true,
        HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' },
      }),
      // Serializes/parses the ProseMirror doc <-> markdown. The stored
      // body stays markdown; the editor never emits or persists HTML.
      TiptapMarkdown.configure({
        html: false,
        breaks: false,
        linkify: true,
        transformPastedText: true,
        transformCopiedText: true,
      }),
    ],
    content: value,
    editorProps: {
      attributes: surfaceAttributes(placeholder, id, ariaLabel, ariaLabelledBy),
      handleDOMEvents: {
        blur: () => {
          onBlurRef.current?.();
          return false;
        },
      },
    },
    onUpdate: ({ editor: e }) => {
      // tiptap-markdown attaches its serializer to editor.storage.markdown.
      const md = (e.storage as { markdown?: MarkdownStore }).markdown;
      const out = md ? md.getMarkdown() : '';
      setSourceText(out);
      onChange(out);
    },
  });

  // Keep the surface's accessible name and id current if the caller changes them.
  useEffect(() => {
    const dom = editor?.view.dom;
    if (!dom) return;
    const attrs = surfaceAttributes(placeholder, id, ariaLabel, ariaLabelledBy);
    for (const name of ['id', 'aria-label', 'aria-labelledby']) {
      const next = attrs[name];
      if (next) dom.setAttribute(name, next);
      else dom.removeAttribute(name);
    }
  }, [editor, placeholder, id, ariaLabel, ariaLabelledBy]);

  // When the parent pushes a new value that differs from what the
  // editor already shows (e.g. after loading a draft or a reset to
  // empty), resync the doc without clobbering in-progress edits.
  useEffect(() => {
    if (!editor) return;
    if (value === sourceTextRef.current) return;
    const md = (editor.storage as { markdown?: MarkdownStore }).markdown;
    const current = md ? md.getMarkdown() : '';
    if (value !== current) {
      setSourceText(value);
      const hasTable = containsGfmTableSyntax(value);
      setSourceHasGfmTable(hasTable);
      if (hasTable) {
        setMode('source');
        return;
      }
      editor.commands.setContent(value || '', false);
    }
  }, [editor, value]);

  // Restore the textarea selection after a toolbar edit changes its value.
  useLayoutEffect(() => {
    const ta = sourceRef.current;
    if (!pendingSelection || !ta || mode !== 'source') return;
    setPendingSelection(null);
    ta.setSelectionRange(pendingSelection.start, pendingSelection.end);
  }, [pendingSelection, mode]);

  const commitSourceEdit = (edit: SourceEdit) => {
    setPendingSelection({ start: edit.start, end: edit.end });
    setSourceText(edit.text);
    setSourceHasGfmTable(containsGfmTableSyntax(edit.text));
    onChange(edit.text);
    sourceRef.current?.focus();
  };

  const editSource = (edit: (text: string, start: number, end: number) => SourceEdit) => {
    const ta = sourceRef.current;
    if (!ta) return;
    commitSourceEdit(edit(ta.value, ta.selectionStart, ta.selectionEnd));
  };

  const focusSurface = (selection?: { from: number; to: number }) => {
    // The closing dialog restores focus to its opener, and focusing a
    // contenteditable/textarea programmatically collapses the browser selection
    // (the editor then adopts the collapsed caret). Reclaim focus afterwards and
    // put the selection the dialog opened with back.
    requestAnimationFrame(() => {
      if (mode === 'source') {
        const ta = sourceRef.current;
        ta?.focus();
        if (ta && selection) ta.setSelectionRange(selection.from, selection.to);
      } else if (selection) {
        editor?.chain().focus().setTextSelection(selection).run();
      } else {
        editor?.commands.focus();
      }
    });
  };

  const openLinkDialog = () => {
    if (mode === 'source') {
      const ta = sourceRef.current;
      if (!ta) return;
      const { selectionStart: start, selectionEnd: end, value: text } = ta;
      const link = findSourceLink(text, start, end);
      linkTarget.current = { from: start, to: end, original: link?.label ?? '' };
      setLinkDialog({
        url: link?.href ?? 'https://',
        text: link?.label ?? text.slice(start, end),
        hasLink: !!link,
      });
      return;
    }
    if (!editor) return;
    const hasLink = editor.isActive('link');
    if (hasLink) editor.chain().extendMarkRange('link').run();
    const { from, to } = editor.state.selection;
    const text = editor.state.doc.textBetween(from, to, ' ');
    linkTarget.current = { from, to, original: text };
    setLinkDialog({
      url: hasLink ? ((editor.getAttributes('link').href as string | undefined) ?? '') : 'https://',
      text,
      hasLink,
    });
  };

  const applyLink = ({ href, text }: { href: string; text: string }) => {
    const { from, to, original } = linkTarget.current;
    setLinkDialog(null);
    if (mode === 'source') {
      const ta = sourceRef.current;
      commitSourceEdit(
        applySourceLink(ta?.value ?? sourceText, from, to, { href, label: text || original }),
      );
    } else if (editor) {
      const chain = editor.chain().focus().setTextSelection({ from, to });
      if (from !== to && (text === '' || text === original)) {
        chain.setLink({ href }).run();
      } else {
        chain
          .insertContentAt(
            { from, to },
            { type: 'text', text: text || href, marks: [{ type: 'link', attrs: { href } }] },
          )
          .run();
      }
    }
    focusSurface();
  };

  const removeLink = () => {
    const { from, to } = linkTarget.current;
    setLinkDialog(null);
    if (mode === 'source') {
      const ta = sourceRef.current;
      commitSourceEdit(removeSourceLink(ta?.value ?? sourceText, from, to));
    } else {
      editor?.chain().focus().setTextSelection({ from, to }).unsetLink().run();
    }
    focusSurface();
  };

  const cancelLink = () => {
    setLinkDialog(null);
    const { from, to } = linkTarget.current;
    focusSurface({ from, to });
  };

  const prefixAction = (kind: LinePrefix) => () =>
    editSource((text, start, end) => toggleLinePrefix(text, start, end, kind));

  // Both directions swap out the focused DOM surface (contenteditable
  // <-> textarea) via the toolbar button, whose onMouseDown prevents the
  // click from ever blurring the old surface first — so neither
  // Tiptap's own blur handler nor the textarea's onBlur fires. Call
  // onBlur explicitly here so a caller autosaving on blur (useDraftField)
  // still commits the surface's latest value instead of leaving the
  // draft dirty until an unrelated blur happens to fire later.
  const switchToSource = () => {
    if (editor) {
      const md = (editor.storage as { markdown?: MarkdownStore }).markdown;
      setSourceText(md ? md.getMarkdown() : '');
    }
    setMode('source');
    onBlurRef.current?.();
    // The toolbar button keeps focus on the surface being removed; hand it on.
    requestAnimationFrame(() => sourceRef.current?.focus());
  };

  const switchToRich = () => {
    const md = sourceText;
    if (sourceHasGfmTable) return;
    if (editor) {
      editor.commands.setContent(md || '', false);
      onChange(md);
    }
    setMode('rich');
    onBlurRef.current?.();
    requestAnimationFrame(() => editor?.commands.focus());
  };

  return (
    <div
      className={`rich-text-editor ${className ?? ''}`}
      onKeyDown={
        onKeyDown &&
        ((event) => {
          const target = event.target as HTMLElement;
          if (target.closest('.ProseMirror, .rich-text-source-input')) onKeyDown(event);
        })
      }
      data-flashing={dataFlashing}
      data-flash-parity={dataFlashParity}
    >
      <div className="rich-text-toolbar" role="toolbar" aria-label="Formatting">
        <ToolbarButton
          label="Bold"
          active={mode === 'rich' && !!editor?.isActive('bold')}
          onClick={() =>
            mode === 'rich'
              ? editor?.chain().focus().toggleBold().run()
              : editSource((t, s, e) => toggleInlineMarker(t, s, e, '**'))
          }
        >
          <b>B</b>
        </ToolbarButton>
        <ToolbarButton
          label="Italic"
          active={mode === 'rich' && !!editor?.isActive('italic')}
          onClick={() =>
            mode === 'rich'
              ? editor?.chain().focus().toggleItalic().run()
              : editSource((t, s, e) => toggleInlineMarker(t, s, e, '_'))
          }
        >
          <i>I</i>
        </ToolbarButton>
        <ToolbarButton
          label="Strikethrough"
          active={mode === 'rich' && !!editor?.isActive('strike')}
          onClick={() =>
            mode === 'rich'
              ? editor?.chain().focus().toggleStrike().run()
              : editSource((t, s, e) => toggleInlineMarker(t, s, e, '~~'))
          }
        >
          <s>S</s>
        </ToolbarButton>
        <ToolbarButton
          label="Heading"
          active={mode === 'rich' && !!editor?.isActive('heading', { level: 2 })}
          onClick={() =>
            mode === 'rich'
              ? editor?.chain().focus().toggleHeading({ level: 2 }).run()
              : prefixAction('heading')()
          }
        >
          H
        </ToolbarButton>
        <ToolbarButton
          label="Bullet list"
          active={mode === 'rich' && !!editor?.isActive('bulletList')}
          onClick={() =>
            mode === 'rich'
              ? editor?.chain().focus().toggleBulletList().run()
              : prefixAction('bullet')()
          }
        >
          •
        </ToolbarButton>
        <ToolbarButton
          label="Numbered list"
          active={mode === 'rich' && !!editor?.isActive('orderedList')}
          onClick={() =>
            mode === 'rich'
              ? editor?.chain().focus().toggleOrderedList().run()
              : prefixAction('ordered')()
          }
        >
          1.
        </ToolbarButton>
        <ToolbarButton
          label="Quote"
          active={mode === 'rich' && !!editor?.isActive('blockquote')}
          onClick={() =>
            mode === 'rich'
              ? editor?.chain().focus().toggleBlockquote().run()
              : prefixAction('quote')()
          }
        >
          ”
        </ToolbarButton>
        <ToolbarButton
          label="Code block"
          active={mode === 'rich' && !!editor?.isActive('codeBlock')}
          onClick={() =>
            mode === 'rich'
              ? editor?.chain().focus().toggleCodeBlock().run()
              : editSource(toggleCodeFence)
          }
        >
          {'</>'}
        </ToolbarButton>
        <ToolbarButton
          label="Link"
          active={mode === 'rich' && !!editor?.isActive('link')}
          onClick={openLinkDialog}
        >
          <LinkIcon />
        </ToolbarButton>
        {/* Spacer pushes the mode toggle to the right edge. */}
        <span className="rich-text-toolbar-spacer" aria-hidden="true" />
        {mode === 'source' && sourceHasGfmTable ? (
          <ToolbarButton
            label="Rich text unavailable for tables"
            onClick={() => undefined}
            disabled
            active
            text="Rich text"
          >
            ✎
          </ToolbarButton>
        ) : (
          <ToolbarButton
            label={mode === 'rich' ? 'Edit raw markdown' : 'Back to rich text'}
            active={mode === 'source'}
            onClick={mode === 'rich' ? switchToSource : switchToRich}
            text={mode === 'rich' ? 'Markdown' : 'Rich text'}
          >
            {mode === 'rich' ? '</>' : '✎'}
          </ToolbarButton>
        )}
      </div>
      <LinkDialog
        value={linkDialog}
        onApply={applyLink}
        onRemove={removeLink}
        onCancel={cancelLink}
      />

      {mode === 'source' && sourceHasGfmTable && (
        <output className="px-2 py-1 text-xs text-muted">
          This entry has a table. Edit it in Markdown mode to keep the table.
        </output>
      )}

      {mode === 'rich' ? (
        <EditorContent editor={editor} className="rich-text-surface-wrap" />
      ) : (
        <div className="rich-text-surface-wrap rich-text-source-wrap">
          <textarea
            ref={sourceRef}
            id={id}
            aria-label={ariaLabel}
            aria-labelledby={ariaLabelledBy}
            className="rich-text-source-input"
            value={sourceText}
            onChange={(e) => {
              setSourceText(e.target.value);
              setSourceHasGfmTable(containsGfmTableSyntax(e.target.value));
              onChange(e.target.value);
            }}
            onBlur={() => onBlur?.()}
            placeholder={placeholder}
          />
          <details className="rich-text-preview">
            <summary className="cursor-pointer text-xs text-muted">Preview</summary>
            <Markdown source={sourceText} className="mt-2" />
          </details>
        </div>
      )}
    </div>
  );
}

interface MarkdownStore {
  getMarkdown: () => string;
}

/**
 * Attributes for the contenteditable surface, mirroring what the source
 * textarea exposes: the same id and accessible name in both modes. Link
 * addresses are validated by the Link dialog and the render pipeline's
 * sanitizer still neutralises dangerous protocols.
 */
function surfaceAttributes(
  placeholder: string,
  id?: string,
  ariaLabel?: string,
  ariaLabelledBy?: string,
): Record<string, string> {
  return {
    class: 'rich-text-surface',
    'data-placeholder': placeholder,
    ...(id ? { id } : {}),
    ...(ariaLabel ? { 'aria-label': ariaLabel } : {}),
    ...(ariaLabelledBy ? { 'aria-labelledby': ariaLabelledBy } : {}),
  };
}

/** Feather-style link icon. Sized to match the toolbar's 0.875rem text. */
function LinkIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
      <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </svg>
  );
}

interface ToolbarButtonProps {
  label: string;
  active: boolean;
  onClick: () => void;
  disabled?: boolean;
  /** Visible text shown beside the glyph (the mode toggle). */
  text?: string;
  children: ReactNode;
}

function ToolbarButton({ label, active, onClick, disabled, text, children }: ToolbarButtonProps) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      className={`rich-text-toolbar-btn${active ? ' on' : ''}${disabled ? ' dim' : ''}`}
      onClick={onClick}
      // Prevent the button from stealing focus from the editor surface.
      onMouseDown={(e) => e.preventDefault()}
    >
      {children}
      {text && <span className="ml-1.5">{text}</span>}
    </button>
  );
}
