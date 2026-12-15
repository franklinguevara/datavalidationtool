'use client';

import { yaml } from '@codemirror/lang-yaml';
import { lintGutter, setDiagnostics, type Diagnostic } from '@codemirror/lint';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { basicSetup } from 'codemirror';
import { indentWithTab } from '@codemirror/commands';
import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react';

export interface YamlIssue {
  line?: number;
  severity: 'error' | 'warning';
  message: string;
}
export interface YamlEditorHandle {
  goToLine: (line: number) => void;
}

/** Colours come from the design tokens (light and dark), never literals. */
const theme = EditorView.theme({
  '&': { backgroundColor: 'var(--surface)', color: 'var(--foreground)', fontSize: '13px', border: '1px solid var(--border-input)', borderRadius: '4px' },
  '&.cm-focused': { outline: '2px solid var(--brand-primary)', outlineOffset: '2px' },
  '.cm-content': { fontFamily: 'var(--font-mono, ui-monospace, monospace)', caretColor: 'var(--foreground)' },
  '.cm-gutters': { backgroundColor: 'var(--surface-sunken)', color: 'var(--muted-foreground)', borderRight: '1px solid var(--border)' },
  '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'color-mix(in srgb, var(--brand-primary) 8%, transparent)' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { backgroundColor: 'color-mix(in srgb, var(--brand-primary) 25%, transparent)' },
  '.cm-scroller': { minHeight: '24rem', maxHeight: '40rem' },
});

function toDiagnostics(state: EditorState, issues: YamlIssue[]): Diagnostic[] {
  return issues.map((i) => {
    const line = state.doc.line(Math.min(Math.max(i.line ?? 1, 1), state.doc.lines));
    return { from: line.from, to: line.to, severity: i.severity, message: i.message };
  });
}

/**
 * YAML editor for rule sets (MR §12.2): CodeMirror 6 with YAML mode, line numbers, and the parser's
 * problems shown inline (gutter markers + underlines). Tab indents; Esc then Tab leaves the editor
 * (CodeMirror's standard escape hatch), so keyboard users are never trapped.
 */
export const YamlEditor = forwardRef<YamlEditorHandle, {
  id?: string;
  value: string;
  onChange: (v: string) => void;
  issues: YamlIssue[];
  readOnly?: boolean;
  ariaLabel: string;
  ariaDescribedBy?: string;
}>(function YamlEditor({ id, value, onChange, issues, readOnly = false, ariaLabel, ariaDescribedBy }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const editable = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          basicSetup,
          keymap.of([indentWithTab]),
          yaml(),
          lintGutter(),
          theme,
          editable.current.of([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
          EditorView.contentAttributes.of({ tabindex: '0', 'aria-label': ariaLabel, ...(ariaDescribedBy ? { 'aria-describedby': ariaDescribedBy } : {}), ...(id ? { id } : {}) }),
          EditorView.updateListener.of((u) => {
            if (u.docChanged) onChangeRef.current(u.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = v;
    return () => {
      v.destroy();
      view.current = null;
    };
    // Created once; value/readOnly/issues are synced below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const v = view.current;
    if (v && v.state.doc.toString() !== value) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } });
  }, [value]);

  useEffect(() => {
    view.current?.dispatch({ effects: editable.current.reconfigure([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]) });
  }, [readOnly]);

  useEffect(() => {
    const v = view.current;
    if (v) v.dispatch(setDiagnostics(v.state, toDiagnostics(v.state, issues)));
  }, [issues, value]);

  useImperativeHandle(ref, () => ({
    goToLine(line: number) {
      const v = view.current;
      if (!v) return;
      const l = v.state.doc.line(Math.min(Math.max(line, 1), v.state.doc.lines));
      v.dispatch({ selection: { anchor: l.from, head: l.to }, effects: EditorView.scrollIntoView(l.from, { y: 'center' }) });
      v.focus();
    },
  }));

  return <div ref={host} className="min-w-0" data-testid="yaml-editor" />;
});
