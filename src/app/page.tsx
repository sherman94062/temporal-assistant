'use client';

import { useState, useRef, useCallback } from 'react';
import dynamic from 'next/dynamic';
import WorkflowDiagram from '@/components/WorkflowDiagram';
import type { Action, Language } from '@/lib/prompts';

const CodeEditor = dynamic(() => import('@/components/CodeEditor'), {
  ssr: false,
  loading: () => (
    <div className="flex-1 flex items-center justify-center bg-[#1e1e1e]">
      <span className="text-gray-600 text-sm">Loading editor…</span>
    </div>
  ),
});

// ── Example workflow showcasing key Temporal features ──────────────────────────

const EXAMPLE_WORKFLOW = `import {
  proxyActivities,
  sleep,
  defineSignal,
  defineQuery,
  setHandler,
  condition,
  ActivityFailure,
  ApplicationFailure,
} from '@temporalio/workflow';
import type * as activities from './activities';

const {
  validateOrder,
  chargePayment,
  fulfillOrder,
  sendConfirmationEmail,
  refundPayment,
} = proxyActivities<typeof activities>({
  startToCloseTimeout: '10 minutes',
  retry: {
    maximumAttempts: 3,
    backoffCoefficient: 2,
    initialInterval: '1 second',
    maximumInterval: '30 seconds',
  },
});

export const cancelSignal = defineSignal<[reason: string]>('cancel');
export const statusQuery = defineQuery<string>('status');

export async function orderFulfillmentWorkflow(
  orderId: string,
  customerId: string
): Promise<{ status: string; message: string }> {
  let status = 'initializing';
  let cancelReason: string | null = null;

  setHandler(cancelSignal, (reason: string) => {
    cancelReason = reason;
  });

  setHandler(statusQuery, () => status);

  try {
    status = 'validating';
    await validateOrder(orderId);

    status = 'charging';
    const paymentId = await chargePayment(orderId, customerId);

    if (cancelReason) {
      await refundPayment(paymentId);
      return { status: 'cancelled', message: \`Cancelled: \${cancelReason}\` };
    }

    status = 'awaiting_fulfillment';
    const fulfilled = await Promise.race([
      fulfillOrder(orderId).then(() => true),
      condition(() => cancelReason !== null, '24 hours').then(() => false),
    ]);

    if (!fulfilled) {
      await refundPayment(paymentId);
      return { status: 'cancelled', message: 'Cancelled during fulfillment' };
    }

    status = 'sending_confirmation';
    await sendConfirmationEmail(customerId, orderId);

    status = 'completed';
    return { status: 'completed', message: 'Order fulfilled successfully' };
  } catch (err) {
    if (err instanceof ActivityFailure) {
      status = 'failed';
      throw ApplicationFailure.create({
        message: \`Order \${orderId} failed: \${err.message}\`,
        nonRetryable: true,
      });
    }
    throw err;
  }
}`;

// ── Action config ──────────────────────────────────────────────────────────────

const ACTIONS: { id: Action; label: string; icon: string; activeClass: string; hoverClass: string }[] = [
  {
    id: 'explain',
    label: 'Explain',
    icon: '💡',
    activeClass: 'bg-sky-600 text-white border-sky-500',
    hoverClass: 'hover:bg-sky-700',
  },
  {
    id: 'visualize',
    label: 'Visualize',
    icon: '📊',
    activeClass: 'bg-violet-600 text-white border-violet-500',
    hoverClass: 'hover:bg-violet-700',
  },
  {
    id: 'debug',
    label: 'Debug',
    icon: '🔍',
    activeClass: 'bg-orange-600 text-white border-orange-500',
    hoverClass: 'hover:bg-orange-700',
  },
];

const LANGUAGES: Language[] = ['TypeScript', 'Python', 'Go', 'Java'];

const LANG_TO_MONACO: Record<Language, string> = {
  TypeScript: 'typescript',
  Python: 'python',
  Go: 'go',
  Java: 'java',
};

// ── Helpers ────────────────────────────────────────────────────────────────────

function extractMermaid(text: string): string {
  const match = text.match(/```mermaid\n([\s\S]*?)```/);
  return match ? match[1].trim() : '';
}

function stripMermaidBlock(text: string): string {
  return text.replace(/```mermaid[\s\S]*?```/g, '').trim();
}

// ── Main component ─────────────────────────────────────────────────────────────

export default function Home() {
  const [code, setCode] = useState(EXAMPLE_WORKFLOW);
  const [language, setLanguage] = useState<Language>('TypeScript');
  const [activeAction, setActiveAction] = useState<Action | null>(null);
  const [output, setOutput] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [copied, setCopied] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const outputRef = useRef<HTMLDivElement>(null);

  const mermaidCode = activeAction === 'visualize' ? extractMermaid(output) : '';
  const textOutput = activeAction === 'visualize' ? stripMermaidBlock(output) : output;

  const handleAnalyze = useCallback(
    async (action: Action) => {
      // Stop streaming if already running
      if (isStreaming) {
        abortRef.current?.abort();
        setIsStreaming(false);
        return;
      }

      setActiveAction(action);
      setOutput('');
      setIsStreaming(true);

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const res = await fetch('/api/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code, action, language }),
          signal: controller.signal,
        });

        if (!res.ok) {
          const text = await res.text();
          setOutput(`⚠️ Error ${res.status}: ${text || res.statusText}`);
          return;
        }

        if (!res.body) {
          setOutput('⚠️ Error: No response body received.');
          return;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const chunk = decoder.decode(value, { stream: true });
          setOutput((prev) => prev + chunk);

          // Auto-scroll to bottom
          requestAnimationFrame(() => {
            if (outputRef.current) {
              outputRef.current.scrollTop = outputRef.current.scrollHeight;
            }
          });
        }
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setOutput(`⚠️ Error: ${(err as Error).message}`);
        }
      } finally {
        setIsStreaming(false);
      }
    },
    [code, language, isStreaming]
  );

  const handleCopy = useCallback(async () => {
    if (!output) return;
    await navigator.clipboard.writeText(output);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [output]);

  return (
    <div className="h-screen flex flex-col overflow-hidden bg-[#0d0d14]">
      {/* ── Header ─────────────────────────────────────────────────────────── */}
      <header className="shrink-0 flex items-center gap-3 px-5 py-2.5 border-b border-[#1e1e30] bg-[#0d0d14]">
        <div className="w-7 h-7 rounded-lg bg-gradient-to-br from-sky-500 via-violet-600 to-orange-500 flex items-center justify-center text-sm select-none">
          ⏱
        </div>
        <h1 className="font-semibold text-gray-100 text-sm tracking-tight">
          Temporal Workflow Assistant
        </h1>
        <div className="ml-auto flex items-center gap-2 text-xs text-gray-600">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shadow-[0_0_6px_#10b981]" />
          Claude Opus 4.6 · Adaptive Thinking
        </div>
      </header>

      {/* ── Main split layout ──────────────────────────────────────────────── */}
      <div className="flex flex-1 overflow-hidden">

        {/* ── Left: Code editor ──────────────────────────────────────────── */}
        <div className="w-1/2 flex flex-col border-r border-[#1e1e30]">
          {/* Editor toolbar */}
          <div className="shrink-0 flex items-center gap-3 px-4 py-2 border-b border-[#1e1e30] bg-[#111118]">
            <span className="text-[11px] font-medium uppercase tracking-widest text-gray-600">
              Source
            </span>
            <div className="ml-auto">
              <select
                value={language}
                onChange={(e) => setLanguage(e.target.value as Language)}
                className="text-xs bg-[#1a1a28] border border-[#2a2a3f] rounded px-2 py-1 text-gray-400 focus:outline-none focus:border-gray-500 cursor-pointer"
              >
                {LANGUAGES.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Editor */}
          <div className="flex-1 overflow-hidden">
            <CodeEditor
              value={code}
              language={LANG_TO_MONACO[language]}
              onChange={(v) => setCode(v ?? '')}
            />
          </div>
        </div>

        {/* ── Right: Analysis panel ──────────────────────────────────────── */}
        <div className="w-1/2 flex flex-col">
          {/* Action toolbar */}
          <div className="shrink-0 flex items-center gap-2 px-4 py-2 border-b border-[#1e1e30] bg-[#111118]">
            {ACTIONS.map((action) => {
              const isActive = activeAction === action.id;
              const isThisRunning = isActive && isStreaming;

              return (
                <button
                  key={action.id}
                  onClick={() => handleAnalyze(action.id)}
                  disabled={isStreaming && !isActive}
                  className={`
                    px-3.5 py-1.5 rounded-md text-xs font-medium border transition-all
                    ${
                      isThisRunning
                        ? 'bg-gray-700 text-gray-300 border-gray-600 cursor-pointer'
                        : isActive && !isStreaming
                        ? action.activeClass + ' ' + action.hoverClass
                        : isStreaming
                        ? 'bg-[#1a1a28] text-gray-700 border-[#2a2a3f] cursor-not-allowed'
                        : 'bg-[#1a1a28] text-gray-400 border-[#2a2a3f] hover:bg-[#22223a] hover:text-gray-200 cursor-pointer'
                    }
                  `}
                >
                  {isThisRunning ? '⏹ Stop' : `${action.icon} ${action.label}`}
                </button>
              );
            })}

            {/* Copy button */}
            {output && !isStreaming && (
              <button
                onClick={handleCopy}
                className="ml-auto text-[11px] text-gray-600 hover:text-gray-400 transition-colors px-2 py-1"
              >
                {copied ? '✓ Copied' : 'Copy'}
              </button>
            )}
          </div>

          {/* Output area */}
          <div
            ref={outputRef}
            className="flex-1 overflow-auto p-5 space-y-5"
          >
            {/* Empty state */}
            {!output && !isStreaming && (
              <div className="flex flex-col items-center justify-center h-full gap-4 text-gray-700 select-none">
                <div className="text-5xl opacity-20">⏱</div>
                <p className="text-sm">Select an action to analyze your workflow</p>
                <div className="flex gap-6 text-xs text-gray-800 mt-1">
                  <span>💡 Explain</span>
                  <span>📊 Visualize</span>
                  <span>🔍 Debug</span>
                </div>
              </div>
            )}

            {/* Analyzing spinner */}
            {isStreaming && !output && (
              <div className="flex items-center gap-2 text-gray-600 text-xs">
                <span className="w-2 h-2 rounded-full bg-sky-500 animate-pulse" />
                Analyzing with Claude Opus 4.6…
              </div>
            )}

            {/* Mermaid diagram */}
            {mermaidCode && (
              <div className="bg-[#111118] rounded-xl border border-[#1e1e30] p-5">
                <p className="text-[10px] uppercase tracking-widest text-gray-700 mb-4 font-medium">
                  Workflow Diagram
                </p>
                <WorkflowDiagram code={mermaidCode} />
              </div>
            )}

            {/* Text output */}
            {textOutput && (
              <div className="relative">
                <pre className="analysis-output">
                  {textOutput}
                  {isStreaming && (
                    <span className="inline-block w-[2px] h-[14px] bg-sky-400 align-middle ml-0.5 cursor-blink" />
                  )}
                </pre>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
