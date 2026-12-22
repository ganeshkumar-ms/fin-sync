import React from 'react';

export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, message: error?.message || 'Unexpected view error' };
  }

  componentDidCatch(error) {
    this.props.onError?.(error);
  }

  reset = () => {
    this.setState({ hasError: false, message: '' });
    this.props.onReset?.();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="ice-panel" role="alert" style={{ padding: 24, margin: 16, textAlign: 'center' }}>
          <div className="overline" style={{ color: '#c86f3b' }}>VIEW RECOVERED</div>
          <h4 style={{ margin: '6px 0 8px', color: 'var(--navy)' }}>
            {this.props.fallbackTitle || 'Something went wrong in this section'}
          </h4>
          <p style={{ fontSize: 12.5, color: 'var(--muted-ice)', margin: '0 0 14px' }}>
            {this.state.message}
          </p>
          <button type="button" className="btn primary" onClick={this.reset}>
            Try again
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
