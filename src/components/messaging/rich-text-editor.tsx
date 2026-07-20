'use client';
/**
 * Copyright (c) 2026 Mark R. Hinkle. All Rights Reserved.
 * Unauthorized copying, modification, or distribution of this file,
 * via any medium, is strictly prohibited.
 */

import { useEffect, useState } from 'react';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import {
  Bold,
  Heading2,
  Heading3,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  Unlink,
} from 'lucide-react';

interface RichTextEditorProps {
  value: string;
  onChange: (html: string, text: string) => void;
  disabled?: boolean;
}

function normalizedEditorLink(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || /[\u0000-\u001f\u007f]/u.test(trimmed)) return null;
  const candidate = /^[a-z][a-z\d+.-]*:/iu.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) return null;
    if (parsed.username || parsed.password) return null;
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      !parsed.hostname
    ) {
      return null;
    }
    return candidate;
  } catch {
    return null;
  }
}

const extensions = [
  StarterKit.configure({
    code: false,
    codeBlock: false,
    heading: { levels: [2, 3] },
    strike: false,
    underline: false,
    link: {
      autolink: false,
      defaultProtocol: 'https',
      linkOnPaste: false,
      openOnClick: false,
      protocols: ['http', 'https', 'mailto'],
      isAllowedUri: (url) => normalizedEditorLink(url) !== null,
      HTMLAttributes: { rel: 'noopener noreferrer', target: '_blank' },
    },
  }),
];

export default function RichTextEditor({
  value,
  onChange,
  disabled = false,
}: RichTextEditorProps) {
  const [showLinkEditor, setShowLinkEditor] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [linkError, setLinkError] = useState('');
  const editor = useEditor({
    extensions,
    content: value || '<p></p>',
    editable: !disabled,
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: {
        id: 'broadcast-body',
        role: 'textbox',
        'aria-label': 'Email body',
        'aria-multiline': 'true',
        'aria-describedby': 'broadcast-body-help',
      },
    },
    onUpdate: ({ editor: updatedEditor }) => {
      onChange(updatedEditor.getHTML(), updatedEditor.state.doc.textContent);
    },
  });

  const state = useEditorState({
    editor,
    selector: ({ editor: currentEditor, transactionNumber }) => ({
      transactionNumber,
      bold: currentEditor?.isActive('bold') ?? false,
      italic: currentEditor?.isActive('italic') ?? false,
      bulletList: currentEditor?.isActive('bulletList') ?? false,
      orderedList: currentEditor?.isActive('orderedList') ?? false,
      heading2: currentEditor?.isActive('heading', { level: 2 }) ?? false,
      heading3: currentEditor?.isActive('heading', { level: 3 }) ?? false,
      link: currentEditor?.isActive('link') ?? false,
    }),
  });
  const textLength = editor?.state.doc.textContent.length ?? 0;

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!disabled);
  }, [disabled, editor]);

  useEffect(() => {
    if (!editor) return;
    const next = value || '<p></p>';
    if (editor.getHTML() !== next) {
      editor.commands.setContent(next, { emitUpdate: false });
    }
  }, [editor, value]);

  function openLinkEditor() {
    if (!editor || disabled) return;
    setLinkUrl(String(editor.getAttributes('link').href ?? ''));
    setLinkError('');
    setShowLinkEditor(true);
  }

  function applyLink() {
    if (!editor || disabled) return;
    const href = normalizedEditorLink(linkUrl);
    if (!href) {
      setLinkError('Use an HTTP, HTTPS, or email link.');
      return;
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
    setLinkError('');
    setShowLinkEditor(false);
  }

  function removeLink() {
    if (disabled) return;
    editor?.chain().focus().extendMarkRange('link').unsetLink().run();
    setLinkError('');
    setLinkUrl('');
    setShowLinkEditor(false);
  }

  const toolbarButton = (
    label: string,
    active: boolean,
    onClick: () => void,
    icon: React.ReactNode
  ) => (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      title={label}
      onClick={onClick}
      disabled={!editor || disabled}
      className={`rounded p-2 transition focus:outline-none focus:ring-2 focus:ring-blue-500 ${
        active
          ? 'bg-blue-600 text-white'
          : 'text-gray-300 hover:bg-gray-700 hover:text-white'
      } disabled:cursor-not-allowed disabled:opacity-40`}
    >
      {icon}
    </button>
  );

  return (
    <div className="overflow-hidden rounded-lg border border-gray-700 bg-gray-900 focus-within:ring-2 focus-within:ring-blue-500">
      <div
        role="toolbar"
        aria-label="Email formatting"
        className="flex flex-wrap items-center gap-1 border-b border-gray-700 p-2"
      >
        {toolbarButton('Bold', state?.bold ?? false, () => {
          editor?.chain().focus().toggleBold().run();
        }, <Bold className="h-4 w-4" />)}
        {toolbarButton('Italic', state?.italic ?? false, () => {
          editor?.chain().focus().toggleItalic().run();
        }, <Italic className="h-4 w-4" />)}
        {toolbarButton('Heading 2', state?.heading2 ?? false, () => {
          editor?.chain().focus().toggleHeading({ level: 2 }).run();
        }, <Heading2 className="h-4 w-4" />)}
        {toolbarButton('Heading 3', state?.heading3 ?? false, () => {
          editor?.chain().focus().toggleHeading({ level: 3 }).run();
        }, <Heading3 className="h-4 w-4" />)}
        {toolbarButton('Bulleted list', state?.bulletList ?? false, () => {
          editor?.chain().focus().toggleBulletList().run();
        }, <List className="h-4 w-4" />)}
        {toolbarButton('Numbered list', state?.orderedList ?? false, () => {
          editor?.chain().focus().toggleOrderedList().run();
        }, <ListOrdered className="h-4 w-4" />)}
        {toolbarButton('Add or edit link', state?.link ?? false, openLinkEditor, (
          <Link2 className="h-4 w-4" />
        ))}
        {state?.link &&
          toolbarButton('Remove link', false, removeLink, (
            <Unlink className="h-4 w-4" />
          ))}
        {toolbarButton('Horizontal rule', false, () => {
          editor?.chain().focus().setHorizontalRule().run();
        }, <Minus className="h-4 w-4" />)}
      </div>

      {showLinkEditor && (
        <div className="space-y-2 border-b border-gray-700 bg-gray-800 p-3">
          <label htmlFor="broadcast-link-url" className="block text-xs text-gray-300">
            Link URL or email address
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id="broadcast-link-url"
              type="text"
              inputMode="url"
              autoComplete="url"
              value={linkUrl}
              disabled={disabled}
              aria-invalid={Boolean(linkError)}
              aria-describedby={linkError ? 'broadcast-link-error' : undefined}
              onChange={(event) => setLinkUrl(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  applyLink();
                }
              }}
              placeholder="https://example.com or mailto:name@example.com"
              className="min-w-0 flex-1 rounded border border-gray-600 bg-gray-900 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <button
              type="button"
              onClick={applyLink}
              disabled={disabled}
              className="rounded bg-blue-600 px-3 py-2 text-sm font-medium hover:bg-blue-700"
            >
              Apply
            </button>
            <button
              type="button"
              onClick={() => setShowLinkEditor(false)}
              disabled={disabled}
              className="rounded border border-gray-600 px-3 py-2 text-sm text-gray-300 hover:bg-gray-700"
            >
              Cancel
            </button>
          </div>
          {linkError && (
            <p
              id="broadcast-link-error"
              role="alert"
              className="text-xs text-red-300"
            >
              {linkError}
            </p>
          )}
        </div>
      )}

      <EditorContent
        editor={editor}
        className="[&_.tiptap]:min-h-48 [&_.tiptap]:px-3 [&_.tiptap]:py-3 [&_.tiptap]:text-sm [&_.tiptap]:outline-none [&_.tiptap_a]:text-blue-300 [&_.tiptap_a]:underline [&_.tiptap_blockquote]:border-l-2 [&_.tiptap_blockquote]:border-gray-600 [&_.tiptap_blockquote]:pl-3 [&_.tiptap_h2]:text-xl [&_.tiptap_h2]:font-semibold [&_.tiptap_h3]:text-lg [&_.tiptap_h3]:font-semibold [&_.tiptap_hr]:my-4 [&_.tiptap_hr]:border-gray-600 [&_.tiptap_ol]:list-decimal [&_.tiptap_ol]:pl-6 [&_.tiptap_p]:my-2 [&_.tiptap_ul]:list-disc [&_.tiptap_ul]:pl-6"
      />
      <div className="flex items-center justify-between border-t border-gray-700 px-3 py-2 text-xs text-gray-500">
        <span id="broadcast-body-help">Formatting is sanitized again before sending.</span>
        <span className={textLength > 20_000 ? 'text-red-300' : ''}>
          {textLength.toLocaleString()} / 20,000 text characters
        </span>
      </div>
    </div>
  );
}
