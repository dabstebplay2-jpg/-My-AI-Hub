import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import {CrashRecovery} from './components/CrashRecovery';
import './styles.css';
import './design-system.css';
import 'katex/dist/katex.min.css';

class ErrorBoundary extends React.Component<React.PropsWithChildren, {hasError: boolean; error: unknown}> {
  state = { hasError: false, error: null };
  static getDerivedStateFromError(error: unknown) {
    return { hasError: true, error };
  }
  render() {
    if (this.state.hasError) {
      return <CrashRecovery error={this.state.error}/>;
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>
);
