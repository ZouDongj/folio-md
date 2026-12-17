import React, { Suspense, lazy } from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource-variable/source-serif-4';
import '@fontsource-variable/figtree';
import '@fontsource-variable/jetbrains-mono';
import 'katex/dist/katex.min.css';
import './styles/tokens.css';
import './styles/app.css';
import './styles/markdown.css';

const isPinWindow =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('window') === 'pin';

const RootComponent = isPinWindow
  ? lazy(() => import('./components/PinBoardApp'))
  : lazy(() => import('./components/App'));

class RootErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  private unsubClose?: () => void;

  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown) {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error),
    };
  }

  componentDidCatch() {
    this.attachErrorCloseFallback();
  }

  componentDidUpdate() {
    if (this.state.hasError) {
      this.attachErrorCloseFallback();
    }
  }

  componentWillUnmount() {
    this.unsubClose?.();
    this.unsubClose = undefined;
  }

  private attachErrorCloseFallback() {
    if (this.unsubClose || !window.folioAPI?.onRequestClose) return;
    this.unsubClose = window.folioAPI.onRequestClose(() => {
      void window.folioAPI?.confirmClose?.();
    });
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div
        role="alert"
        style={{
          minHeight: '100vh',
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          justifyContent: 'center',
          gap: '12px',
          padding: '24px',
          background: 'var(--bg-canvas, #faf9f5)',
          color: 'var(--text-primary, #2d2c28)',
          fontFamily: 'var(--font-sans, sans-serif)',
          textAlign: 'center',
        }}
      >
        <div style={{ fontSize: '15px', fontWeight: 600 }}>Folio encountered an unexpected error</div>
        {this.state.message && (
          <pre
            style={{
              maxWidth: '520px',
              whiteSpace: 'pre-wrap',
              fontSize: '12px',
              opacity: 0.75,
              margin: 0,
            }}
          >
            {this.state.message}
          </pre>
        )}
        <button
          type="button"
          onClick={() => window.location.reload()}
          style={{
            padding: '6px 14px',
            borderRadius: '7px',
            border: '1px solid var(--border-strong, rgba(20,20,19,0.2))',
            background: 'var(--bg-elevated, #ffffff)',
            color: 'inherit',
            cursor: 'pointer',
          }}
        >
          Reload
        </button>
      </div>
    );
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <RootErrorBoundary>
      <Suspense fallback={null}>
        <RootComponent />
      </Suspense>
    </RootErrorBoundary>
  </React.StrictMode>
);
