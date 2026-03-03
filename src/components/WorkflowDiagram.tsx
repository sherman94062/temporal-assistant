'use client';

import { useEffect, useRef, useState } from 'react';

interface Props {
  code: string;
}

let diagramCounter = 0;

export default function WorkflowDiagram({ code }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const [isRendering, setIsRendering] = useState(false);

  useEffect(() => {
    if (!code.trim() || !containerRef.current) return;

    const container = containerRef.current;
    setIsRendering(true);
    setError('');

    const diagramId = `mermaid-diagram-${++diagramCounter}`;

    import('mermaid')
      .then(({ default: mermaid }) => {
        mermaid.initialize({
          startOnLoad: false,
          theme: 'base',
          themeVariables: {
            background: '#13131f',
            primaryColor: '#1e2a4a',
            primaryTextColor: '#c9d1d9',
            primaryBorderColor: '#30364a',
            lineColor: '#7aa2f7',
            secondaryColor: '#1a2035',
            tertiaryColor: '#13131f',
            textColor: '#c9d1d9',
            mainBkg: '#1e2a4a',
            nodeBorder: '#30364a',
            clusterBkg: '#1a1a2e',
            titleColor: '#e2e8f0',
            edgeLabelBackground: '#13131f',
            fontFamily: 'ui-monospace, Consolas, monospace',
            fontSize: '13px',
          },
          flowchart: {
            curve: 'basis',
            padding: 20,
          },
          securityLevel: 'loose',
        });

        return mermaid.render(diagramId, code);
      })
      .then(({ svg }) => {
        if (container) {
          container.innerHTML = svg;
          const svgEl = container.querySelector('svg');
          if (svgEl) {
            svgEl.style.maxWidth = '100%';
            svgEl.style.height = 'auto';
            svgEl.removeAttribute('height');
          }
        }
      })
      .catch((err) => {
        console.error('Mermaid render error:', err);
        setError(
          'Could not render diagram — the generated Mermaid syntax may have an error. The raw source is shown below.'
        );
        if (container) container.innerHTML = '';
      })
      .finally(() => {
        setIsRendering(false);
      });
  }, [code]);

  if (error) {
    return (
      <div className="text-amber-400 text-xs p-3 bg-amber-900/20 rounded-lg border border-amber-800/50">
        ⚠️ {error}
      </div>
    );
  }

  return (
    <div className="relative">
      {isRendering && (
        <div className="flex items-center gap-2 text-gray-600 text-xs py-4 justify-center">
          <span className="w-2 h-2 bg-violet-500 rounded-full animate-pulse" />
          Rendering diagram...
        </div>
      )}
      <div
        ref={containerRef}
        className={`mermaid-container flex justify-center transition-opacity duration-200 ${
          isRendering ? 'opacity-0' : 'opacity-100'
        }`}
      />
    </div>
  );
}
