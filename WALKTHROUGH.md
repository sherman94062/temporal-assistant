# Step-by-Step Code Walkthrough

**Audience:** Technical, comfortable with TypeScript and React
**Purpose:** Understanding how each file works, why it's built the way it is, and how the pieces connect

---

## The Architecture in One Picture

```
┌─────────────────────────────────────────────────────────────────┐
│  Browser                                                        │
│                                                                 │
│  ┌──────────────────┐    ┌───────────────────────────────────┐  │
│  │  Monaco Editor   │    │  Analysis Panel                   │  │
│  │  (page.tsx)      │    │  (page.tsx)                       │  │
│  │                  │    │                                   │  │
│  │  code: string    │───►│  [Explain] [Visualize] [Debug]    │  │
│  │  language: enum  │    │                                   │  │
│  │                  │    │  ┌─────────────┐ ┌─────────────┐  │  │
│  │  CodeEditor.tsx  │    │  │  Mermaid    │ │  Text pre   │  │  │
│  └──────────────────┘    │  │  Diagram    │ │  (streamed) │  │  │
│                           │  └─────────────┘ └─────────────┘  │  │
│                           └─────────────┬─────────────────────┘  │
│                                         │ fetch POST             │
└─────────────────────────────────────────┼────────────────────────┘
                                          │
┌─────────────────────────────────────────▼────────────────────────┐
│  Next.js Server                                                  │
│                                                                  │
│  api/analyze/route.ts                                            │
│                                                                  │
│  getSystemPrompt()  ──►  client.messages.stream()                │
│  (prompts.ts)              (Anthropic SDK)                       │
│                              │                                   │
│                         text_delta events                        │
│                              │                                   │
│                         TransformStream ──► Response (chunked)   │
└──────────────────────────────────────────────────────────────────┘
```

Five files do all the work:

| File | Role |
|---|---|
| `src/lib/prompts.ts` | System prompts — what Claude knows and how to respond |
| `src/app/api/analyze/route.ts` | Streaming API endpoint — calls Anthropic, pipes tokens to browser |
| `src/components/CodeEditor.tsx` | Monaco editor wrapper — syntax highlighting, language switching |
| `src/components/WorkflowDiagram.tsx` | Mermaid renderer — turns Claude's diagram text into SVG |
| `src/app/page.tsx` | Main UI — editor, buttons, state machine, streaming read loop |

---

## Step 1 — The System Prompts: `src/lib/prompts.ts` (lines 1–94)

```typescript
export type Action = 'explain' | 'visualize' | 'debug';
export type Language = 'TypeScript' | 'Python' | 'Go' | 'Java';

export function getSystemPrompt(action: Action, language: Language): string {
  const base = `You are an expert in Temporal.io workflow orchestration with deep knowledge
    of ${language} and Temporal SDK best practices...`;

  switch (action) {
    case 'explain': return `${base}\n\nAnalyze the provided workflow code...`;
    case 'visualize': return `${base}\n\nAnalyze the workflow code and produce a Mermaid flowchart...`;
    case 'debug': return `${base}\n\nPerform a thorough code review...`;
  }
}
```

This is the AI's mission brief. The base string runs on every action — it establishes Claude as a Temporal expert for the specific language the user has selected. The `language` interpolation matters: "deep knowledge of Python" and "deep knowledge of TypeScript" produce meaningfully different reasoning about SDK idioms.

Each action gets a distinct system prompt that controls structure, tone, and output format.

**`explain` (lines 8–31):** Mandates six headings — Overview, Activities, Control Flow, Temporal Features Used, Error Handling & Compensation, Notable Design Decisions. The headings are hardcoded rather than suggested so Claude always produces them in the same order and the user knows where to look.

**`visualize` (lines 33–52):** The most constrained prompt. It specifies:
- Diagram direction (`flowchart TD`, not LR or BT)
- Node shapes for each element type (rectangle for activities, diamond for decisions, etc.)
- A requirement that labels come from the actual code, not invented names
- That a `mermaid` fenced code block must wrap the output

That last requirement is how the frontend knows what to extract — not by asking Claude to format JSON or use some custom delimiter, but by relying on Markdown's standard code fence syntax.

**`debug` (lines 54–89):** Specifies a rigid per-issue format:
```
**[SEVERITY] Title**
- Problem: ...
- Location: ...
- Fix: ...
```
And enumerates seven review categories in a fixed order. Without the severity format, Claude would produce a prose essay. The structured format makes findings scannable and actionable.

**What to notice:** The system prompt is the most important lever in the whole application. Changing a few words here — adding "be brief" or removing the heading requirements — would radically change every response Claude produces. The rest of the code is infrastructure for getting the prompt to Claude and the response back to the user.

---

## Step 2 — The Streaming Endpoint: `src/app/api/analyze/route.ts` (lines 1–91)

### The client (lines 4–6)

```typescript
const client = new Anthropic({
  apiKey: process.env.ANTHROPIC_API_KEY,
});
```

Instantiated once at module scope, not inside the request handler. This matters because Next.js keeps server modules warm between requests — creating a new Anthropic client on every POST would be wasteful. The API key comes from `.env.local`, never from the request body.

### Validation (lines 8–32)

```typescript
if (!code?.trim()) {
  return new Response('No code provided', { status: 400 });
}
if (!action || !validActions.includes(action as Action)) {
  return new Response('Invalid action. Must be: explain, visualize, or debug', { status: 400 });
}
if (!process.env.ANTHROPIC_API_KEY) {
  return new Response('ANTHROPIC_API_KEY is not set...', { status: 500 });
}
```

Three guards in order: bad input, bad action, missing key. The API key check produces a human-readable error message that tells you exactly what to do, rather than letting the Anthropic SDK throw an opaque 401 that arrives mid-stream.

### The stream pipe (lines 37–91)

This is the core mechanism:

```typescript
const encoder = new TextEncoder();
const transformStream = new TransformStream<Uint8Array, Uint8Array>();
const writer = transformStream.writable.getWriter();

// Fire the Anthropic call WITHOUT awaiting it
(async () => {
  try {
    const stream = client.messages.stream({ ... });

    for await (const event of stream) {
      if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
        await writer.write(encoder.encode(event.delta.text));    // token by token
      }
    }
  } finally {
    await writer.close();
  }
})();

// Return the readable end immediately — browser starts receiving before Anthropic finishes
return new Response(transformStream.readable, {
  headers: {
    'Content-Type': 'text/plain; charset=utf-8',
    'Transfer-Encoding': 'chunked',
    'Cache-Control': 'no-cache, no-store',
    'X-Accel-Buffering': 'no',        // tells nginx not to buffer the stream
  },
});
```

The `TransformStream` acts as a pipe between two async processes running at different speeds:
- The **Anthropic stream** produces tokens at the LLM's generation rate
- The **browser reader** consumes them at network speed

The IIFE (immediately invoked async function) starts the Anthropic call and runs it to completion in the background. The `return new Response(...)` executes immediately after — before any tokens have arrived — so the browser gets a 200 with headers right away and starts reading. If this were written with `await`, the HTTP response wouldn't start until Claude finished generating, defeating the purpose of streaming.

**The event filter (lines 62–68):**
```typescript
for await (const event of stream) {
  if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
    await writer.write(encoder.encode(event.delta.text));
  }
}
```

Claude with adaptive thinking produces two kinds of content blocks: `thinking` (internal reasoning, not shown to users) and `text` (the actual response). The filter passes only `text_delta` events. Thinking blocks stream through but are silently discarded — the user sees only the final answer, while Claude reasons internally about the code.

**What to notice:** The `thinking: { type: 'adaptive' }` parameter (line 52) is what makes Claude decide how hard to think before responding. On a simple workflow it may skip extended thinking entirely. On a complex one with concurrent sagas and subtle signal-handling bugs, it will think for several seconds before the first token of output arrives. The user experiences this as a brief pause, then text appearing — the same pattern as a good consultant who considers before answering.

---

## Step 3 — The Code Editor: `src/components/CodeEditor.tsx` (lines 1–60)

```typescript
const CodeEditor = dynamic(() => import('@/components/CodeEditor'), {
  ssr: false,    // ← this is in page.tsx, not CodeEditor.tsx itself
  loading: () => <div>Loading editor…</div>,
});
```

The component itself is straightforward — a thin wrapper around `@monaco-editor/react`:

```typescript
return (
  <Editor
    height="100%"
    language={language}
    value={value}
    onChange={onChange}
    theme="vs-dark"
    options={MONACO_OPTIONS}
  />
);
```

The interesting part is why it needs `ssr: false` in the parent. Monaco Editor uses browser-only APIs (`window`, `document`, `Worker`) extensively — it literally ships the same engine that powers VS Code. On the server, there is no DOM. Running Monaco during server-side rendering would throw immediately.

`dynamic(() => import('@/components/CodeEditor'), { ssr: false })` tells Next.js to skip this component entirely during the server render pass, substitute a loading placeholder, then mount the real component once the browser has initialized. The user never notices — the rest of the page renders normally while Monaco boots.

**The editor options (lines 12–40):**

```typescript
const MONACO_OPTIONS = {
  fontSize: 13,
  fontFamily: "'JetBrains Mono', 'Cascadia Code', 'Fira Code', Consolas, ...",
  fontLigatures: true,      // renders → as a single arrow glyph
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  wordWrap: 'on',
  automaticLayout: true,    // resizes when the panel resizes
  glyphMargin: false,       // removes the left gutter used for breakpoints
  overviewRulerLanes: 0,    // removes the right-side minimap ruler
};
```

`automaticLayout: true` is the critical one for this split-panel layout. Without it, Monaco measures its size once at mount and never recalculates — making the editor the wrong size if the browser window changes. With it, Monaco uses a `ResizeObserver` internally to stay correctly sized.

---

## Step 4 — The Diagram Renderer: `src/components/WorkflowDiagram.tsx` (lines 1–103)

```typescript
let diagramCounter = 0;   // module-level, increments across re-renders

export default function WorkflowDiagram({ code }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const diagramId = `mermaid-diagram-${++diagramCounter}`;

    import('mermaid')                          // dynamic import — browser only
      .then(({ default: mermaid }) => {
        mermaid.initialize({ ... });
        return mermaid.render(diagramId, code); // converts Mermaid text → SVG string
      })
      .then(({ svg }) => {
        container.innerHTML = svg;             // write SVG into the DOM
        svgEl.removeAttribute('height');       // make it responsive
      })
      .catch(() => setError('...'));

  }, [code]);   // re-runs every time the extracted Mermaid code changes
}
```

Same SSR problem as Monaco, different solution. WorkflowDiagram is a regular `'use client'` component — React's server renderer will process it, but it puts the Mermaid import inside `useEffect`, which only runs in the browser. The server renders `<div ref={containerRef} />` (an empty div) and leaves it alone. The browser runs the effect, Mermaid loads, and the SVG appears.

**The `diagramCounter` (line 9):** Mermaid requires each rendered diagram to have a globally unique DOM ID. If you render two diagrams with the same ID, Mermaid's internal cache returns the first SVG for the second call. A module-level counter that increments on every render guarantees uniqueness without needing a UUID library.

**The theme variables (lines 30–46):**
```typescript
mermaid.initialize({
  theme: 'base',        // start from the minimal theme, not 'default' or 'dark'
  themeVariables: {
    background: '#13131f',
    primaryColor: '#1e2a4a',     // activity node fill
    lineColor: '#7aa2f7',        // edge/arrow color — a soft blue
    primaryTextColor: '#c9d1d9', // text inside nodes
    ...
  },
  securityLevel: 'loose',        // allows SVG clickable elements if Claude adds them
});
```

`theme: 'base'` is used instead of `'dark'` because `'dark'` hard-codes many colors and won't respect `themeVariables` overrides. `'base'` respects everything you set and defaults the rest, which gives full control over the palette.

**The error path (lines 67–73):**
```typescript
.catch((err) => {
  setError('Could not render diagram — the generated Mermaid syntax may have an error.');
  if (container) container.innerHTML = '';
});
```

Claude occasionally produces Mermaid that is syntactically almost-correct — a missing arrow type, a node label with a special character that Mermaid's parser rejects. When that happens the error message surfaces in amber, the raw diagram text is still visible in the text output below it, and the user can copy it and paste it into a Mermaid live editor to diagnose.

---

## Step 5 — The Main Page: `src/app/page.tsx` (lines 1–378)

This file holds the state machine that connects everything else.

### The SSR bypass for Monaco (lines 8–15)

```typescript
const CodeEditor = dynamic(() => import('@/components/CodeEditor'), {
  ssr: false,
  loading: () => (
    <div className="flex-1 flex items-center justify-center bg-[#1e1e1e]">
      <span className="text-gray-600 text-sm">Loading editor…</span>
    </div>
  ),
});
```

`WorkflowDiagram` handles its own SSR problem via `useEffect`. `CodeEditor` needs `ssr: false` at the import site because Monaco's worker modules — the JavaScript language service, TypeScript checker, etc. — must be bundled for the browser specifically, and Next.js needs to know not to include them in the server bundle at all.

### State (lines 152–159)

```typescript
const [code, setCode] = useState(EXAMPLE_WORKFLOW);      // the editor content
const [language, setLanguage] = useState<Language>('TypeScript');
const [activeAction, setActiveAction] = useState<Action | null>(null);
const [output, setOutput] = useState('');                 // accumulated streamed text
const [isStreaming, setIsStreaming] = useState(false);
const [copied, setCopied] = useState(false);
const abortRef = useRef<AbortController | null>(null);    // ref, not state — no re-render
const outputRef = useRef<HTMLDivElement>(null);           // for auto-scroll
```

`abortRef` is a ref rather than state because changing it should not trigger a re-render — it's only read in the cleanup path when the user clicks Stop.

### The two parse helpers (lines 140–147)

```typescript
function extractMermaid(text: string): string {
  const match = text.match(/```mermaid\n([\s\S]*?)```/);
  return match ? match[1].trim() : '';
}

function stripMermaidBlock(text: string): string {
  return text.replace(/```mermaid[\s\S]*?```/g, '').trim();
}
```

These run on every render but are trivially cheap. `extractMermaid` returns the content between the Mermaid fences — only when the closing fence is present. While Claude is still generating, the closing ``` hasn't arrived yet, so the function returns an empty string and no diagram is shown. The moment streaming delivers the closing fence, the match succeeds and the diagram appears. The user sees: text streaming in → diagram fades in → explanation text continues.

`stripMermaidBlock` removes the raw fenced block from the text so it isn't shown redundantly below the rendered diagram.

### The streaming read loop (lines 164–224)

```typescript
const handleAnalyze = useCallback(async (action: Action) => {

  // If already streaming, abort this call acts as a stop button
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

  const res = await fetch('/api/analyze', {
    method: 'POST',
    body: JSON.stringify({ code, action, language }),
    signal: controller.signal,     // lets the user cancel mid-stream
  });

  const reader = res.body.getReader();
  const decoder = new TextDecoder();

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    const chunk = decoder.decode(value, { stream: true });  // stream:true handles split UTF-8
    setOutput((prev) => prev + chunk);                      // append, don't replace

    requestAnimationFrame(() => {
      outputRef.current.scrollTop = outputRef.current.scrollHeight;   // auto-scroll
    });
  }

}, [code, language, isStreaming]);
```

`decoder.decode(value, { stream: true })` is the detail that handles multi-byte characters correctly. Without `{ stream: true }`, a Unicode character that gets split across two network chunks — possible with emoji in output — would decode the first chunk as a replacement character `?` and the second as garbage. The streaming mode holds incomplete byte sequences across calls.

`setOutput((prev) => prev + chunk)` uses the functional update form. If you write `setOutput(output + chunk)` instead, React's closure captures the value of `output` at the time the callback was created, not the current value — and fast-arriving chunks overwrite each other rather than accumulating. The functional form always sees the latest state.

**The button state machine (lines 288–313):**

```
Button state                 Condition
──────────────────────────────────────────────────────────
"⏹ Stop"    (gray)           isActive && isStreaming
Colored + active             isActive && !isStreaming (last completed)
Disabled (faded)             isStreaming && !isActive (different button running)
Default (idle)               !isStreaming
```

Each button plays one of four roles at any given moment. Only the active streaming button shows "Stop" — clicking any other button while streaming is a no-op because they're `disabled`. This prevents submitting a second request while one is in flight.

---

## Step 6 — The Example Workflow (lines 19–101 of `page.tsx`)

The pre-loaded TypeScript workflow isn't arbitrary — it's chosen to exercise every major Temporal primitive at once:

```
Feature               Where it appears
─────────────────────────────────────────────────────────────
proxyActivities       Lines 31–45: five activities with retry policy
defineSignal          Line 47: typed cancel signal
defineQuery           Line 48: status query
setHandler            Lines 57–61: two handler registrations
Promise.race          Lines 76–79: activity vs condition timeout
condition()           Line 78: 24-hour timer on cancellation
ActivityFailure       Lines 92–97: typed error handling
ApplicationFailure    Lines 94–96: non-retryable terminal error
refundPayment         Lines 71, 82: saga-pattern compensation
```

Running "Debug" on this workflow produces interesting findings: the `cancelReason` check after `chargePayment` (line 70) is not atomic with the payment — a signal arriving between the payment completing and the check executing will see `cancelReason` set but the payment will have already gone through. This is a real race condition that Claude catches.

Running "Visualize" shows the `Promise.race` as a fork-join with two branches: one resolving when `fulfillOrder` completes, one resolving when the 24-hour condition fires.

---

## The Full Data Flow

```
User pastes code in Monaco editor
        │
        │  onChange → setCode()
        ▼
page.tsx — code: string (React state)
        │
        │  User clicks "Explain" / "Visualize" / "Debug"
        ▼
handleAnalyze(action)
        │
        │  POST /api/analyze
        │  body: { code, action, language }
        ▼
route.ts
        │
        ├── getSystemPrompt(action, language)   ← prompts.ts
        │
        ├── client.messages.stream({
        │     model: 'claude-opus-4-6',
        │     thinking: { type: 'adaptive' },   ← Claude reasons internally
        │     system: systemPrompt,
        │     messages: [{ role: 'user', content: code }]
        │   })
        │
        │   [thinking blocks discarded silently]
        │   [text_delta events → TransformStream → chunked HTTP]
        ▼
page.tsx — reader.read() loop
        │
        │  setOutput(prev => prev + chunk)
        │
        ├── extractMermaid(output)  → if complete: mermaidCode: string
        │                                              │
        │                                              ▼
        │                                    WorkflowDiagram.tsx
        │                                    import('mermaid') [browser only]
        │                                    mermaid.render(id, code)
        │                                    container.innerHTML = svg
        │
        └── stripMermaidBlock(output) → textOutput: string
                                                  │
                                                  ▼
                                       <pre className="analysis-output">
                                       {textOutput}  [cursor blinks while streaming]
```

---

## Summary

| File | Key design decision | Why |
|---|---|---|
| `prompts.ts` | Structured headings hardcoded in prompt | Forces consistent output format; user knows where to look |
| `route.ts` | IIFE starts Anthropic stream; Response returns immediately | Browser receives 200 and starts reading before first token arrives |
| `route.ts` | Filters `text_delta` only | Adaptive thinking blocks stay hidden; user sees clean output |
| `CodeEditor.tsx` | `dynamic({ ssr: false })` in parent | Monaco uses browser APIs unavailable at server render time |
| `WorkflowDiagram.tsx` | `import('mermaid')` inside `useEffect` | Same problem, different solution: SSR skips effects entirely |
| `WorkflowDiagram.tsx` | Module-level `diagramCounter` | Mermaid requires globally unique IDs per render; counter guarantees it |
| `page.tsx` | `setOutput(prev => prev + chunk)` | Functional update reads current state, not closure-captured snapshot |
| `page.tsx` | Mermaid only extracted when closing fence present | Diagram appears at the moment generation completes, not mid-parse |
