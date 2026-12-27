import { Component, type ErrorInfo, type ReactNode } from 'react'

// An error boundary: if one block crashes while drawing, show the error in
// that block instead of blanking the whole app.
type Props = { name: string; children: ReactNode }
type State = { error: Error | null }

export class BlockBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`The ${this.props.name} block crashed:`, error, info.componentStack)
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children
    return (
      <div className="node node--crashed">
        <div className="node-header">
          <span>{this.props.name}</span>
        </div>
        <div className="node-body">
          <div className="message message--error">
            This block hit an error: {this.state.error.message}
          </div>
          <button
            className="nodrag btn btn--secondary"
            onClick={() => this.setState({ error: null })}
          >
            Try again
          </button>
        </div>
      </div>
    )
  }
}
