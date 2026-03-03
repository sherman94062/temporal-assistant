'use client';

import Editor, { type OnMount } from '@monaco-editor/react';
import { useRef } from 'react';

interface Props {
  value: string;
  language: string;
  onChange: (value: string | undefined) => void;
}

const MONACO_OPTIONS: Parameters<OnMount>[1]['createModel'] extends undefined
  ? object
  : object = {
  fontSize: 13,
  fontFamily:
    "'JetBrains Mono', 'Cascadia Code', 'Fira Code', Consolas, 'Courier New', monospace",
  fontLigatures: true,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  wordWrap: 'on' as const,
  lineNumbers: 'on' as const,
  renderWhitespace: 'none' as const,
  folding: true,
  automaticLayout: true,
  tabSize: 2,
  insertSpaces: true,
  padding: { top: 14, bottom: 14 },
  scrollbar: {
    verticalScrollbarSize: 6,
    horizontalScrollbarSize: 6,
  },
  overviewRulerLanes: 0,
  hideCursorInOverviewRuler: true,
  renderLineHighlight: 'line' as const,
  lineDecorationsWidth: 0,
  lineNumbersMinChars: 3,
  glyphMargin: false,
  contextmenu: false,
};

export default function CodeEditor({ value, language, onChange }: Props) {
  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);

  const handleMount: OnMount = (editor) => {
    editorRef.current = editor;
  };

  return (
    <Editor
      height="100%"
      language={language === 'typescript' ? 'typescript' : language}
      value={value}
      onChange={onChange}
      onMount={handleMount}
      theme="vs-dark"
      options={MONACO_OPTIONS}
    />
  );
}
